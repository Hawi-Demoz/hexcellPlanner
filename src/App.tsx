import React, { useState, useMemo, useEffect, useRef } from 'react';
import * as d3 from 'd3';
import { 
  Hexagon, 
  Settings, 
  Layers, 
  Maximize, 
  Info, 
  ChevronRight, 
  Calculator,
  Map as MapIcon,
  Zap
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import Markdown from 'react-markdown';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';

// --- Types ---
interface Point {
  x: number;
  y: number;
}

interface HexCell {
  id: string;
  center: Point;
  q: number;
  r: number;
  isInside: boolean;
  clusterId: number;
}

// --- Constants & Math Helpers ---
const SQRT3 = Math.sqrt(3);

/**
 * Technical Explanation Content
 */
const TECHNICAL_DOC = `
# Hexagonal Cell Planning & Cluster Layout

In cellular network design, the **Hexagonal Grid** is the gold standard for representing radio coverage. Unlike squares or triangles, hexagons provide a near-circular coverage area while allowing for a seamless, non-overlapping tessellation of the plane.

## 1. Hexagonal Geometry & Grid Generation

A regular hexagon is defined by its radius $R$ (distance from center to vertex). In a "Pointy Top" orientation:

- **Side Length ($s$):** $s = R$
- **Width ($w$):** $w = \sqrt{3}R$ (flat-to-flat distance)
- **Height ($h$):** $h = 2R$ (vertex-to-vertex distance)

### Spacing Formulas
To ensure perfect tessellation, the spacing between adjacent cell centers is derived as follows:

- **Horizontal Spacing ($\Delta x$):** $\Delta x = \sqrt{3}R$
- **Vertical Spacing ($\Delta y$):** $\Delta y = \frac{3}{2}R$

Every subsequent row is offset horizontally by $\frac{\sqrt{3}}{2}R$ to nest the hexagons correctly.

## 2. Cell Center Placement Algorithm

The algorithm for placing cells over an arbitrary service area follows these steps:

1. **Bounding Box:** Calculate the minimum bounding box $(x_{min}, y_{min}, x_{max}, y_{max})$ of the service area.
2. **Grid Initialization:** Start at $y_{min}$ and iterate vertically with step $\Delta y$.
3. **Row Iteration:** For each row $j$:
   - Calculate the horizontal offset: $offset = (j \pmod 2) \cdot \frac{\sqrt{3}}{2}R$.
   - Iterate horizontally from $x_{min}$ to $x_{max}$ with step $\Delta x$.
4. **Point-in-Polygon (PIP) Test:** For each candidate center $(x, y)$, check if it (or its coverage area) intersects the service area polygon.
   - **Strict Clipping:** Only include centers inside the polygon.
   - **Buffer Clipping:** Include centers if any vertex of the hexagon is inside or within a guard margin.

## 3. Coverage & Cell Count Estimation

### Effective Coverage
The area of a single hexagon is:
$$A_{hex} = \frac{3\sqrt{3}}{2}R^2 \approx 2.598R^2$$

If a guard margin $G$ (overlap) is required, the effective radius $R_{eff}$ used for placement is reduced, or the spacing is tightened. Total cell count $N_{total}$ for an area $A_{total}$ is roughly:
$$N_{total} \approx \frac{A_{total}}{A_{hex} \cdot (1 - \text{overlap})}$$

## 4. Cluster Layout (Frequency Reuse)

To avoid Co-Channel Interference (CCI), adjacent cells use different frequency sets. A **Cluster** is a group of $N$ cells that collectively use the entire available spectrum.

The number of cells per cluster $N$ must satisfy:
$$N = i^2 + ij + j^2$$
where $i$ and $j$ are non-negative integers (shift parameters).

Common values:
- $N=3$ ($i=1, j=1$)
- $N=4$ ($i=2, j=0$)
- $N=7$ ($i=2, j=1$) — *Most common for macro-cells*

### Mapping Logic
For a cell at axial coordinates $(q, r)$, the cluster ID can be calculated as:
$$\text{ClusterID} = (q \cdot i + r \cdot (i+j)) \pmod N$$
`;

const PSEUDOCODE = `
\`\`\`text
// ALGORITHM: Hexagonal Grid Generation
FUNCTION generateHexGrid(polygon, R, overlap):
    dx = sqrt(3) * R * (1 - overlap)
    dy = 1.5 * R * (1 - overlap)
    
    bbox = getBoundingBox(polygon)
    cells = []
    
    FOR row FROM 0 TO (bbox.height / dy):
        y = bbox.minY + row * dy
        offsetX = (row % 2 == 0) ? 0 : (dx / 2)
        
        FOR col FROM 0 TO (bbox.width / dx):
            x = bbox.minX + col * dx + offsetX
            center = Point(x, y)
            
            IF isPointInPolygon(center, polygon) OR 
               intersectsPolygon(hexagon(center, R), polygon):
                cells.push(createCell(center, row, col))
                
    RETURN cells

// ALGORITHM: Frequency Reuse Mapping
FUNCTION assignCluster(cell, N, i, j):
    // Convert to axial coordinates (q, r)
    q = cell.col - floor(cell.row / 2)
    r = cell.row
    
    clusterID = (q * i + r * (i + j)) % N
    RETURN clusterID
\`\`\`
`;

// --- Components ---

export default function App() {
  const [radius, setRadius] = useState(40);
  const [overlap, setOverlap] = useState(0);
  const [clusterN, setClusterN] = useState(7);
  const [viewMode, setViewMode] = useState<'visual' | 'docs'>('visual');
  const [geometryType, setGeometryType] = useState<'rectangle' | 'polygon'>('rectangle');
  const [serviceArea, setServiceArea] = useState<{ width: number; height: number }>({ width: 800, height: 500 });
  
  // Default polygon points (a complex shape)
  const [polygonPoints, setPolygonPoints] = useState<[number, number][]>([
    [100, 100], [400, 50], [700, 150], [750, 400], [500, 450], [200, 400], [50, 250]
  ]);
  
  const containerRef = useRef<HTMLDivElement>(null);

  // Derived cluster parameters (i, j) for common N
  const clusterParams = useMemo(() => {
    const map: Record<number, [number, number]> = {
      3: [1, 1],
      4: [2, 0],
      7: [2, 1],
      9: [3, 0],
      12: [2, 2],
      13: [3, 1],
      19: [3, 2]
    };
    return map[clusterN] || [2, 1];
  }, [clusterN]);

  // Generate Hex Cells
  const cells = useMemo(() => {
    const R = radius;
    const dx = SQRT3 * R * (1 - overlap);
    const dy = 1.5 * R * (1 - overlap);
    
    const margin = R * 2;
    const width = serviceArea.width;
    const height = serviceArea.height;
    
    const results: HexCell[] = [];
    const [i_param, j_param] = clusterParams;

    const rows = Math.ceil(height / dy) + 2;
    const cols = Math.ceil(width / dx) + 2;

    for (let r = -1; r < rows; r++) {
      const y = r * dy;
      const offsetX = (r % 2 === 0) ? 0 : dx / 2;
      
      for (let c = -1; c < cols; c++) {
        const x = c * dx + offsetX;
        
        // Axial coordinates for cluster mapping
        const q_axial = c - Math.floor(r / 2);
        const r_axial = r;

        const clusterId = Math.abs((q_axial * i_param + r_axial * (i_param + j_param)) % clusterN);

        let isInside = false;
        if (geometryType === 'rectangle') {
          isInside = x >= 0 && x <= width && y >= 0 && y <= height;
        } else {
          isInside = d3.polygonContains(polygonPoints, [x, y]);
        }

        results.push({
          id: `${r}-${c}`,
          center: { x, y },
          q: q_axial,
          r: r_axial,
          isInside,
          clusterId
        });
      }
    }
    return results;
  }, [radius, overlap, clusterN, serviceArea, clusterParams, geometryType, polygonPoints]);

  const clusterColors = [
    '#3b82f6', '#ef4444', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899', '#06b6d4', 
    '#f97316', '#84cc16', '#14b8a6', '#6366f1', '#d946ef', '#f43f5e', '#10b981'
  ];

  return (
    <div className="min-h-screen flex flex-col bg-slate-50">
      {/* Header */}
      <header className="bg-white border-b border-slate-200 px-6 py-4 flex items-center justify-between sticky top-0 z-50">
        <div className="flex items-center gap-3">
          <div className="bg-blue-600 p-2 rounded-lg text-white">
            <Hexagon size={24} />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900 tracking-tight">HexCell Planner Pro</h1>
            <p className="text-xs text-slate-500 font-medium uppercase tracking-wider">Radio Network Engineering Suite</p>
          </div>
        </div>
        
        <nav className="flex bg-slate-100 p-1 rounded-xl">
          <button 
            onClick={() => setViewMode('visual')}
            className={`px-4 py-1.5 rounded-lg text-sm font-semibold transition-all ${viewMode === 'visual' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
          >
            Visual Planner
          </button>
          <button 
            onClick={() => setViewMode('docs')}
            className={`px-4 py-1.5 rounded-lg text-sm font-semibold transition-all ${viewMode === 'docs' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
          >
            Technical Docs
          </button>
        </nav>
      </header>

      <main className="flex-1 flex overflow-hidden">
        <AnimatePresence mode="wait">
          {viewMode === 'visual' ? (
            <motion.div 
              key="visual"
              initial={{ opacity: 0, x: -20 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 20 }}
              className="flex-1 flex overflow-hidden"
            >
              {/* Sidebar Controls */}
              <aside className="w-80 bg-white border-r border-slate-200 p-6 overflow-y-auto flex flex-col gap-8">
                <section>
                  <div className="flex items-center gap-2 mb-4 text-slate-900">
                    <MapIcon size={18} className="text-blue-600" />
                    <h2 className="font-bold">Service Area Geometry</h2>
                  </div>
                  <div className="flex bg-slate-100 p-1 rounded-xl mb-4">
                    <button 
                      onClick={() => setGeometryType('rectangle')}
                      className={`flex-1 py-1.5 rounded-lg text-xs font-bold transition-all ${geometryType === 'rectangle' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500'}`}
                    >
                      Rectangle
                    </button>
                    <button 
                      onClick={() => setGeometryType('polygon')}
                      className={`flex-1 py-1.5 rounded-lg text-xs font-bold transition-all ${geometryType === 'polygon' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500'}`}
                    >
                      Polygon
                    </button>
                  </div>
                  
                  {geometryType === 'rectangle' ? (
                    <div className="space-y-4">
                      <div>
                        <label className="block text-[10px] font-bold text-slate-400 uppercase mb-1">Width (m)</label>
                        <input 
                          type="number" value={serviceArea.width} 
                          onChange={(e) => setServiceArea(prev => ({ ...prev, width: Number(e.target.value) }))}
                          className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-sm font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-slate-400 uppercase mb-1">Height (m)</label>
                        <input 
                          type="number" value={serviceArea.height} 
                          onChange={(e) => setServiceArea(prev => ({ ...prev, height: Number(e.target.value) }))}
                          className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-sm font-mono"
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
                      <p className="text-[10px] text-slate-500 leading-tight">
                        Polygon mode active. The grid is clipped to the custom boundary defined by the coordinates.
                      </p>
                      <button 
                        onClick={() => setPolygonPoints([[100, 100], [600, 50], [750, 250], [600, 450], [100, 400], [50, 200]])}
                        className="mt-2 w-full py-1.5 bg-white border border-slate-200 rounded-lg text-[10px] font-bold text-slate-600 hover:bg-slate-100 transition-colors"
                      >
                        Reset Polygon
                      </button>
                    </div>
                  )}
                </section>

                <section>
                  <div className="flex items-center gap-2 mb-4 text-slate-900">
                    <Settings size={18} className="text-blue-600" />
                    <h2 className="font-bold">Grid Parameters</h2>
                  </div>
                  
                  <div className="space-y-6">
                    <div>
                      <label className="block text-xs font-bold text-slate-500 uppercase mb-2">Cell Radius (R)</label>
                      <input 
                        type="range" min="10" max="100" value={radius} 
                        onChange={(e) => setRadius(Number(e.target.value))}
                        className="w-full h-2 bg-slate-200 rounded-lg appearance-none cursor-pointer accent-blue-600"
                      />
                      <div className="flex justify-between mt-1 text-sm font-mono text-slate-600">
                        <span>10m</span>
                        <span className="font-bold text-blue-600">{radius}m</span>
                        <span>100m</span>
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-slate-500 uppercase mb-2">Overlap / Guard Margin</label>
                      <input 
                        type="range" min="0" max="0.5" step="0.01" value={overlap} 
                        onChange={(e) => setOverlap(Number(e.target.value))}
                        className="w-full h-2 bg-slate-200 rounded-lg appearance-none cursor-pointer accent-blue-600"
                      />
                      <div className="flex justify-between mt-1 text-sm font-mono text-slate-600">
                        <span>0%</span>
                        <span className="font-bold text-blue-600">{(overlap * 100).toFixed(0)}%</span>
                        <span>50%</span>
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-slate-500 uppercase mb-2">Cluster Size (N)</label>
                      <select 
                        value={clusterN}
                        onChange={(e) => setClusterN(Number(e.target.value))}
                        className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-sm font-semibold focus:ring-2 focus:ring-blue-500 outline-none"
                      >
                        {[3, 4, 7, 9, 12, 13, 19].map(n => (
                          <option key={n} value={n}>N = {n} (Reuse Pattern)</option>
                        ))}
                      </select>
                    </div>
                  </div>
                </section>

                <section className="bg-blue-50 rounded-2xl p-4 border border-blue-100">
                  <div className="flex items-center gap-2 mb-3 text-blue-900">
                    <Calculator size={18} />
                    <h2 className="font-bold">Network Stats</h2>
                  </div>
                  <div className="space-y-3">
                    <div className="flex justify-between items-center">
                      <span className="text-sm text-blue-700">Total Cells:</span>
                      <span className="text-lg font-mono font-bold text-blue-900">{cells.filter(c => c.isInside).length}</span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-sm text-blue-700">Cell Area:</span>
                      <span className="text-sm font-mono font-bold text-blue-900">{(2.598 * radius * radius).toFixed(0)} m²</span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-sm text-blue-700">Reuse Dist:</span>
                      <span className="text-sm font-mono font-bold text-blue-900">{(Math.sqrt(3 * clusterN) * radius).toFixed(1)} m</span>
                    </div>
                  </div>
                </section>

                <div className="mt-auto pt-6 border-t border-slate-100">
                  <div className="flex items-center gap-2 text-slate-400 text-xs font-medium">
                    <Info size={14} />
                    <span>Drag the area to resize (Simulation)</span>
                  </div>
                </div>
              </aside>

              {/* Canvas Area */}
              <div className="flex-1 bg-slate-100 relative overflow-hidden flex items-center justify-center p-8">
                <div 
                  className="bg-white shadow-2xl rounded-sm relative border border-slate-300"
                  style={{ width: serviceArea.width, height: serviceArea.height }}
                >
                  <svg 
                    width="100%" 
                    height="100%" 
                    viewBox={`0 0 ${serviceArea.width} ${serviceArea.height}`}
                    className="absolute inset-0"
                  >
                    <defs>
                      <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse">
                        <path d="M 40 0 L 0 0 0 40" fill="none" stroke="#f1f5f9" strokeWidth="1"/>
                      </pattern>
                    </defs>
                    <rect width="100%" height="100%" fill="url(#grid)" />
                    
                    {/* Geometry Boundary */}
                    {geometryType === 'rectangle' ? (
                      <rect 
                        x="0" y="0" width={serviceArea.width} height={serviceArea.height} 
                        fill="none" stroke="#3b82f6" strokeWidth="2" strokeDasharray="4,4"
                      />
                    ) : (
                      <polygon 
                        points={polygonPoints.map(p => p.join(',')).join(' ')}
                        fill="none" stroke="#3b82f6" strokeWidth="2" strokeDasharray="4,4"
                      />
                    )}
                    
                    {/* Hexagons */}
                    {cells.map((cell) => {
                      const points = [];
                      for (let i = 0; i < 6; i++) {
                        const angle = (Math.PI / 180) * (60 * i - 30);
                        points.push(`${cell.center.x + radius * Math.cos(angle)},${cell.center.y + radius * Math.sin(angle)}`);
                      }
                      
                      return (
                        <g key={cell.id} className="transition-all duration-300">
                          <polygon
                            points={points.join(' ')}
                            fill={cell.isInside ? clusterColors[cell.clusterId % clusterColors.length] : 'transparent'}
                            fillOpacity={cell.isInside ? 0.15 : 0}
                            stroke={cell.isInside ? clusterColors[cell.clusterId % clusterColors.length] : '#e2e8f0'}
                            strokeWidth={cell.isInside ? 2 : 0.5}
                            strokeDasharray={cell.isInside ? "" : "2,2"}
                          />
                          {cell.isInside && radius > 25 && (
                            <text
                              x={cell.center.x}
                              y={cell.center.y}
                              textAnchor="middle"
                              dominantBaseline="middle"
                              className="text-[10px] font-bold pointer-events-none"
                              fill={clusterColors[cell.clusterId % clusterColors.length]}
                            >
                              {cell.clusterId + 1}
                            </text>
                          )}
                        </g>
                      );
                    })}
                  </svg>
                  
                  {/* Service Area Label */}
                  <div className="absolute top-4 left-4 bg-white/80 backdrop-blur px-3 py-1 rounded-full border border-slate-200 text-[10px] font-bold text-slate-500 uppercase tracking-widest shadow-sm">
                    Service Area: {serviceArea.width}m x {serviceArea.height}m
                  </div>
                </div>
              </div>
            </motion.div>
          ) : (
            <motion.div 
              key="docs"
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -20 }}
              className="flex-1 overflow-y-auto bg-white"
            >
              <div className="max-w-4xl mx-auto px-8 py-12">
                <div className="markdown-body">
                  <Markdown remarkPlugins={[remarkMath]} rehypePlugins={[rehypeKatex]}>
                    {TECHNICAL_DOC}
                  </Markdown>
                  
                  <h2 className="text-2xl font-semibold mt-8 mb-4 text-slate-800 border-b border-slate-200 pb-2">5. Algorithm Pseudocode</h2>
                  <Markdown>{PSEUDOCODE}</Markdown>

                  <h2 className="text-2xl font-semibold mt-8 mb-4 text-slate-800 border-b border-slate-200 pb-2">6. Visualization Strategy</h2>
                  <p>
                    To visualize this system in a tool like <strong>Python (Matplotlib)</strong> or <strong>MATLAB</strong>, follow these plotting steps:
                  </p>
                  <ul>
                    <li><strong>Geometry:</strong> Define a function <code>get_hex_vertices(center, R)</code> that returns the 6 vertices using polar coordinates.</li>
                    <li><strong>Plotting Loop:</strong> Iterate through the generated cell list. Use <code>Polygon</code> patches for each cell.</li>
                    <li><strong>Color Mapping:</strong> Assign colors based on <code>clusterID</code> using a discrete colormap (e.g., <code>tab10</code> or <code>Set3</code>).</li>
                    <li><strong>Boundary:</strong> Overlay the service area polygon using a thick black line to show clipping accuracy.</li>
                  </ul>

                  <div className="mt-12 p-6 bg-slate-900 rounded-2xl text-slate-300 border border-slate-800">
                    <div className="flex items-center gap-2 mb-4 text-blue-400">
                      <Zap size={20} />
                      <h3 className="font-bold text-white m-0">Engineering Assumptions</h3>
                    </div>
                    <ul className="text-sm space-y-2 list-none pl-0">
                      <li>• <strong>Flat Earth Model:</strong> Calculations assume a Cartesian plane (suitable for small-to-medium urban areas).</li>
                      <li>• <strong>Uniform Propagation:</strong> Assumes isotropic antennas and uniform path loss (idealized hexagonal coverage).</li>
                      <li>• <strong>Perfect Tessellation:</strong> Assumes no physical obstructions preventing ideal site placement.</li>
                    </ul>
                  </div>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </main>

      {/* Footer Status Bar */}
      <footer className="bg-white border-t border-slate-200 px-6 py-2 flex items-center justify-between text-[10px] font-bold text-slate-400 uppercase tracking-widest">
        <div className="flex gap-6">
          <span className="flex items-center gap-1"><MapIcon size={12} /> Projection: Cartesian</span>
          <span className="flex items-center gap-1"><Layers size={12} /> Grid: Pointy-Top Hex</span>
        </div>
        <div>
          System Ready • v1.0.4
        </div>
      </footer>
    </div>
  );
}
