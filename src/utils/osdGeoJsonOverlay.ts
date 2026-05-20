/**
 * SVG overlay GeoJSON nad OpenSeadragon WSI (pixle plného rozlíšenia, Y dole – podobne ako QuPath).
 */
import OpenSeadragon from 'openseadragon';

/** Minimálny typ pre GeoJSON z API (bez závislosti na @types/geojson) */
export type GeoJsonOverlayCollection = {
    type: 'FeatureCollection';
    features: Array<{
        type: 'Feature';
        geometry: GeoJsonGeometry | null;
        properties?: Record<string, unknown> | null;
    }>;
};

type GeoJsonGeometry =
    | { type: 'Polygon'; coordinates: number[][][] }
    | { type: 'MultiPolygon'; coordinates: number[][][][] }
    | { type: 'LineString'; coordinates: number[][] }
    | { type: 'MultiLineString'; coordinates: number[][][] }
    | { type: 'Point'; coordinates: number[] }
    | { type: 'GeometryCollection'; geometries: GeoJsonGeometry[] };

/** OpenSeadragon inštancia (modul má v projekte prázdne typy) */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type OsdViewer = any;

function imageToViewerPixels(viewer: OsdViewer, ix: number, iy: number): { x: number; y: number } {
    const viewport = viewer.viewport;
    const Point = (OpenSeadragon as unknown as { Point: new (x: number, y: number) => unknown }).Point;
    const imagePoint = new Point(ix, iy);
    const vp = viewport.imageToViewportCoordinates(imagePoint);
    return viewport.viewportToViewerElementCoordinates(vp);
}

function projectRing(viewer: OsdViewer, ring: number[][]): string {
    if (ring.length === 0) return '';
    const parts: string[] = [];
    for (let i = 0; i < ring.length; i++) {
        const [x, y] = ring[i];
        const p = imageToViewerPixels(viewer, x, y);
        parts.push(i === 0 ? `M ${p.x} ${p.y}` : `L ${p.x} ${p.y}`);
    }
    parts.push('Z');
    return parts.join(' ');
}

function strokeFillFromProps(props: Record<string, unknown> | null | undefined): { stroke: string; fill: string } {
    const p = props as Record<string, unknown> | null;
    const cls = p?.classification as { color?: number[] } | undefined;
    const c = cls?.color;
    if (Array.isArray(c) && c.length >= 3) {
        const [r, g, b] = c;
        return {
            stroke: `rgb(${r},${g},${b})`,
            fill: `rgba(${r},${g},${b},0.12)`,
        };
    }
    return { stroke: 'rgba(0, 220, 180, 0.95)', fill: 'rgba(0, 220, 180, 0.08)' };
}

function appendGeometryPaths(
    viewer: OsdViewer,
    svg: SVGSVGElement,
    geometry: GeoJsonGeometry,
    props: Record<string, unknown> | null | undefined
): void {
    const { stroke, fill } = strokeFillFromProps(props);
    const isLine = geometry.type === 'LineString' || geometry.type === 'MultiLineString';

    const addPath = (d: string, close: boolean) => {
        if (!d) return;
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', close ? d : d);
        path.setAttribute('fill', isLine ? 'none' : fill);
        path.setAttribute('stroke', stroke);
        path.setAttribute('stroke-width', '1');
        path.setAttribute('vector-effect', 'non-scaling-stroke');
        svg.appendChild(path);
    };

    if (geometry.type === 'Polygon') {
        for (const ring of geometry.coordinates) {
            addPath(projectRing(viewer, ring), true);
        }
        return;
    }
    if (geometry.type === 'MultiPolygon') {
        for (const poly of geometry.coordinates) {
            for (const ring of poly) {
                addPath(projectRing(viewer, ring), true);
            }
        }
        return;
    }
    if (geometry.type === 'LineString') {
        const ring = geometry.coordinates.map(([x, y]) => [x, y]);
        if (ring.length === 0) return;
        const pts = ring.map(([x, y]) => imageToViewerPixels(viewer, x, y));
        const d = pts.map((p, i) => (i === 0 ? `M ${p.x} ${p.y}` : `L ${p.x} ${p.y}`)).join(' ');
        addPath(d, false);
        return;
    }
    if (geometry.type === 'MultiLineString') {
        for (const line of geometry.coordinates) {
            const ring = line.map(([x, y]) => [x, y]);
            if (ring.length === 0) continue;
            const pts = ring.map(([x, y]) => imageToViewerPixels(viewer, x, y));
            const d = pts.map((p, i) => (i === 0 ? `M ${p.x} ${p.y}` : `L ${p.x} ${p.y}`)).join(' ');
            addPath(d, false);
        }
        return;
    }
    if (geometry.type === 'Point') {
        const [x, y] = geometry.coordinates;
        const p = imageToViewerPixels(viewer, x, y);
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute(
            'd',
            `M ${p.x} ${p.y} m -4,0 a 4,4 0 1,0 8,0 a 4,4 0 1,0 -8,0`
        );
        path.setAttribute('fill', stroke);
        path.setAttribute('stroke', stroke);
        path.setAttribute('stroke-width', '1');
        svg.appendChild(path);
        return;
    }
    if (geometry.type === 'GeometryCollection') {
        for (const g of geometry.geometries) {
            appendGeometryPaths(viewer, svg, g, props);
        }
    }
}

/**
 * Pripojí SVG nad viewer container, prekreslí pri pohlade. Vráti cleanup.
 */
export function attachGeoJsonOverlay(
    viewer: OsdViewer,
    viewerContainer: HTMLElement,
    collection: GeoJsonOverlayCollection
): () => void {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    Object.assign(svg.style, {
        position: 'absolute',
        left: '0',
        top: '0',
        width: '100%',
        height: '100%',
        zIndex: '12',
        pointerEvents: 'none',
        overflow: 'visible',
    });
    viewerContainer.style.position = 'relative';
    viewerContainer.appendChild(svg);

    const redraw = () => {
        const w = viewerContainer.clientWidth;
        const h = viewerContainer.clientHeight;
        svg.setAttribute('width', String(w));
        svg.setAttribute('height', String(h));
        while (svg.firstChild) {
            svg.removeChild(svg.firstChild);
        }

        for (const feat of collection.features ?? []) {
            if (!feat.geometry) continue;
            appendGeometryPaths(viewer, svg, feat.geometry, feat.properties);
        }
    };

    const onChange = () => {
        redraw();
    };

    viewer.addHandler('open', onChange);
    viewer.addHandler('animation', onChange);
    viewer.addHandler('resize', onChange);
    viewer.addHandler('rotate', onChange);
    viewer.addHandler('flip', onChange);
    window.addEventListener('resize', onChange);

    redraw();

    return () => {
        viewer.removeHandler('open', onChange);
        viewer.removeHandler('animation', onChange);
        viewer.removeHandler('resize', onChange);
        viewer.removeHandler('rotate', onChange);
        viewer.removeHandler('flip', onChange);
        window.removeEventListener('resize', onChange);
        svg.remove();
    };
}
