import { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import OpenSeadragon from 'openseadragon';
import '../styles/Table.css';
import { DataHandlerService } from '../application/Application/DataHandlerService';
import { AuthService } from '../application/Application/AuthService';
import { attachGeoJsonOverlay, type GeoJsonOverlayCollection } from '../utils/osdGeoJsonOverlay';
import Footer from '../components/layout/Footer';

type TiffFileEntry = {
    id: string;
    last_modified: string;
    size_bytes: number;
    priority?: WsiCardPriority;
    status?: 'ready' | 'pending' | 'complete' | 'error' | string;
    task_id?: string | null;
};
type TiffFileResponse = { tiff_files: TiffFileEntry[] };
type WsiCardStatus = 'complete' | 'pending' | 'error';
type WsiCardPriority = 'low' | 'medium' | 'high';
type PriorityFilter = 'all' | WsiCardPriority;
type OverlayVariant = 'resnet' | 'attention';
type WsiAnalysisCard = {
    wsiName: string;
    uploadedAt: string;
    findings: string;
    tiffId: string;
    status: WsiCardStatus;
    priority: WsiCardPriority;
};

/**
 * OpenSeadragon IIIF skladá URL s čiarkami v ceste (region/size).
 * Niektoré proxy (nginx) s tým majú problém; XHR potom zlyhá bez jasného HTTP kódu.
 * Zakódujeme každý segment — server dostane po decode tie isté hodnoty.
 */
function encodeIiifTileUrlSegments(url: string): string {
    try {
        const u = new URL(url);
        const parts = u.pathname.split('/').map((seg: string) => (seg.length ? encodeURIComponent(seg) : ''));
        const path = parts.join('/') || '/';
        return `${u.origin}${path}${u.search}${u.hash}`;
    } catch {
        return url;
    }
}

/** Zobrazovaný názov WSI (karta) → id TIFFu z /get-tiff-files (pre IIIF cestu). */
function resolveTiffIdForWsi(wsiDisplayName: string, ids: string[]): string | null {
    if (ids.length === 0) return null;
    const exact = ids.find((id) => id === wsiDisplayName);
    if (exact) return exact;
    const stripExt = (s: string) => s.replace(/\.[^/.]+$/, '');
    const base = stripExt(wsiDisplayName);
    const byBase = ids.find((id) => stripExt(id) === base || id === base);
    if (byBase) return byBase;
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
    const n = norm(wsiDisplayName);
    const fuzzy = ids.find((id) => {
        const ni = norm(id);
        return ni.includes(n) || n.includes(ni);
    });
    return fuzzy ?? null;
}

function GeoJSONList() {
    const [searchTerm, setSearchTerm] = useState('');
    const [priorityFilter, setPriorityFilter] = useState<PriorityFilter>('all');
    const [tiffFiles, setTiffFiles] = useState<TiffFileEntry[]>([]);
    const [viewerTiffId, setViewerTiffId] = useState<string | null>(null);
    const [isWindowFocused, setIsWindowFocused] = useState<boolean>(() => !document.hidden);
    const [viewDetailsModal, setViewDetailsModal] = useState<{
        title: string;
        wsiName: string;
        body: string;
        tiffId: string | null;
    } | null>(null);
    /** Načítanie IIIF + OSD; viewer sa zobrazí až po 'ready' */
    const [wsiViewerStatus, setWsiViewerStatus] = useState<'idle' | 'loading' | 'ready' | 'error' | 'no_tiff'>('idle');
    const dataServiceRef = useRef(new DataHandlerService());
    const pollingIntervalsRef = useRef<{ [taskId: string]: ReturnType<typeof setInterval> }>({});
    const [wsiStatusByTiffId, setWsiStatusByTiffId] = useState<Record<string, WsiCardStatus>>({});
    const apiHost = process.env.REACT_APP_FAST_API_HOST || '';
    const iiifInfoAbortRef = useRef<AbortController | null>(null);
    const geoJsonAbortRef = useRef<AbortController | null>(null);
    const osdViewerRef = useRef<{ destroy: () => void } | null>(null);
    const geoJsonOverlayCleanupRef = useRef<(() => void) | null>(null);
    const [showGeoJsonOverlay, setShowGeoJsonOverlay] = useState(false);
    const [overlayVariant, setOverlayVariant] = useState<OverlayVariant>('resnet');
    const [overlayHint, setOverlayHint] = useState<string | null>(null);
    /** Inkrement po vytvorení OSD viewera – overlay effect čaká na hotový ref */
    const [viewerEpoch, setViewerEpoch] = useState(0);

    const closeViewDetailsModal = useCallback(() => {
        iiifInfoAbortRef.current?.abort();
        iiifInfoAbortRef.current = null;
        geoJsonAbortRef.current?.abort();
        geoJsonAbortRef.current = null;
        geoJsonOverlayCleanupRef.current?.();
        geoJsonOverlayCleanupRef.current = null;
        osdViewerRef.current?.destroy();
        osdViewerRef.current = null;
        setViewerEpoch(0);
        setShowGeoJsonOverlay(false);
        setOverlayHint(null);
        setViewDetailsModal(null);
        setViewerTiffId(null);
        setOsdContainerEl(null);
        setWsiViewerStatus('idle');
    }, []);

    const openViewDetails = (card: WsiAnalysisCard, title: string) => {
        const tiffId = card.tiffId;
        setViewerTiffId(tiffId || null);
        setViewDetailsModal({
            title,
            wsiName: card.wsiName,
            body: card.findings,
            tiffId: tiffId || null,
        });
        setWsiViewerStatus(tiffId ? 'loading' : 'no_tiff');
    };

    const viewDetailsCloseRef = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        if (!viewDetailsModal) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') closeViewDetailsModal();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [viewDetailsModal, closeViewDetailsModal]);

    useEffect(() => {
        if (!viewDetailsModal) return;
        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => {
            document.body.style.overflow = prevOverflow;
        };
    }, [viewDetailsModal]);

    useEffect(() => {
        if (!viewDetailsModal) return;
        const id = requestAnimationFrame(() => viewDetailsCloseRef.current?.focus());
        return () => cancelAnimationFrame(id);
    }, [viewDetailsModal]);

    useEffect(() => {
        const fetchTiffs = async () => {
            try {
                const response = await AuthService.fetchWithAuth(
                    `${apiHost}/ikem_api/get-tiff-files`
                );
                if (!response.ok) return;
                const data: TiffFileResponse = await response.json();
                setTiffFiles(data.tiff_files ?? []);
            } catch (e) {
                console.error('Error fetching TIFF list for viewer:', e);
            }
        };
        fetchTiffs();
    }, [apiHost]);

    useEffect(() => {
        const activeTiffIds = new Set(tiffFiles.map((file) => file.id));
        const taskToTiffs = new Map<string, string[]>();
        const initialStatuses: Record<string, WsiCardStatus> = {};

        tiffFiles.forEach((file) => {
            const normalizedStatus =
                file.status === 'pending' ? 'pending' :
                    file.status === 'error' ? 'error' :
                        'complete';
            initialStatuses[file.id] = normalizedStatus;
            if (!file.task_id) return;
            const current = taskToTiffs.get(file.task_id) ?? [];
            taskToTiffs.set(file.task_id, [...current, file.id]);
        });
        setWsiStatusByTiffId(initialStatuses);

        const startPolling = (taskId: string, affectedTiffIds: string[]) => {
            const pollInterval = setInterval(async () => {
                try {
                    const taskStatus = await dataServiceRef.current.checkTaskStatus(taskId);
                    if (taskStatus.status === 'Pending') {
                        setWsiStatusByTiffId((prev) => {
                            const next = { ...prev };
                            affectedTiffIds.forEach((id) => {
                                if (activeTiffIds.has(id)) next[id] = 'pending';
                            });
                            return next;
                        });
                        return;
                    }

                    const resolvedStatus: WsiCardStatus =
                        taskStatus.status === 'Success' ? 'complete' : 'error';

                    setWsiStatusByTiffId((prev) => {
                        const next = { ...prev };
                        affectedTiffIds.forEach((id) => {
                            if (activeTiffIds.has(id)) next[id] = resolvedStatus;
                        });
                        return next;
                    });

                    dataServiceRef.current.removeTask(taskId);
                    clearInterval(pollInterval);
                    delete pollingIntervalsRef.current[taskId];
                } catch (error) {
                    console.error('Error polling WSI task status:', error);
                }
            }, 5000);

            pollingIntervalsRef.current[taskId] = pollInterval;
        };

        taskToTiffs.forEach((affectedTiffIds, taskId) => {
            if (!pollingIntervalsRef.current[taskId]) {
                startPolling(taskId, affectedTiffIds);
            }
        });

        Object.keys(pollingIntervalsRef.current).forEach((taskId) => {
            if (!taskToTiffs.has(taskId)) {
                clearInterval(pollingIntervalsRef.current[taskId]);
                delete pollingIntervalsRef.current[taskId];
            }
        });

    }, [tiffFiles]);

    useEffect(() => {
        return () => {
            Object.keys(pollingIntervalsRef.current).forEach((taskId) => {
                clearInterval(pollingIntervalsRef.current[taskId]);
            });
            pollingIntervalsRef.current = {};
        };
    }, []);

    const tiffIds = useMemo(() => tiffFiles.map((f) => f.id), [tiffFiles]);

    /** Ak sa zoznam TIFFov doťahá až po otvorení modalu, doplníme mapovanie názov → id. */
    useEffect(() => {
        if (!viewDetailsModal || tiffFiles.length === 0) return;
        if (viewDetailsModal.tiffId) return;
        const tiffId = resolveTiffIdForWsi(viewDetailsModal.wsiName, tiffIds);
        if (!tiffId) return;
        setViewerTiffId(tiffId);
        setViewDetailsModal((prev) => (prev ? { ...prev, tiffId } : null));
        setWsiViewerStatus('loading');
    }, [tiffFiles, tiffIds, viewDetailsModal]);

    const formatWsiUploadDate = useCallback((isoDate: string) => {
        const date = new Date(isoDate);
        if (Number.isNaN(date.getTime())) return isoDate;
        return date.toLocaleDateString('sk-SK', {
            year: 'numeric',
            month: 'long',
            day: 'numeric',
        });
    }, []);

    const wsiAnalysisCards = useMemo<WsiAnalysisCard[]>(() => {
        return tiffFiles
            .slice()
            .sort((a, b) => new Date(b.last_modified).getTime() - new Date(a.last_modified).getTime())
            .map((file) => ({
                wsiName: file.id,
                uploadedAt: file.last_modified,
                findings: 'Findings will be available after analysis is completed for this slide.',
                tiffId: file.id,
                status: wsiStatusByTiffId[file.id] ?? 'complete',
                priority: file.priority ?? 'low',
            }));
    }, [tiffFiles, wsiStatusByTiffId]);

    const handleDownloadResults = async (tiffId: string) => {
        try {
            await dataServiceRef.current.downloadWsiResults(tiffId);
        } catch (error) {
            console.error('Error downloading WSI results bundle:', error);
        }
    };

    const filteredWsiAnalysisCards = useMemo(() => {
        const normalizedSearch = searchTerm.trim().toLowerCase();
        return wsiAnalysisCards.filter((card) => {
            const matchesSearch = !normalizedSearch || card.wsiName.toLowerCase().includes(normalizedSearch);
            const matchesPriority = priorityFilter === 'all' || card.priority === priorityFilter;
            return matchesSearch && matchesPriority;
        });
    }, [wsiAnalysisCards, searchTerm, priorityFilter]);

    const completedAnalysesCount = useMemo(
        () => wsiAnalysisCards.filter((card) => card.status === 'complete').length,
        [wsiAnalysisCards]
    );
    const pendingResultsCount = useMemo(
        () => wsiAnalysisCards.filter((card) => card.status === 'pending').length,
        [wsiAnalysisCards]
    );
    const averageAccuracyLabel = '--%';

    const osdContainerRef = useRef<HTMLDivElement | null>(null);
    /** Kontajner v pop-upe — state, aby sa OSD init spustil až po mounte refu */
    const [osdContainerEl, setOsdContainerEl] = useState<HTMLDivElement | null>(null);
    const bindOsdContainer = (el: HTMLDivElement | null) => {
        osdContainerRef.current = el;
        setOsdContainerEl(el);
    };
    const iiifInfoUrl = viewerTiffId
        ? `${apiHost}/ikem_api/iiif/${viewerTiffId
            .split('/')
            .map((seg) => encodeURIComponent(seg))
            .join('/')}/info.json`
        : null;

    // OpenSeadragon neposiela ajaxHeaders pri prvom načítaní info.json (IIIF) → 401.
    // Načítame info.json cez fetchWithAuth a predáme už parsovaný objekt ako tileSources.
    useEffect(() => {
        const onVisibility = () => {
            setIsWindowFocused(!document.hidden);
        };
        const onFocus = () => setIsWindowFocused(true);
        const onBlur = () => setIsWindowFocused(false);
        document.addEventListener('visibilitychange', onVisibility);
        window.addEventListener('focus', onFocus);
        window.addEventListener('blur', onBlur);
        return () => {
            document.removeEventListener('visibilitychange', onVisibility);
            window.removeEventListener('focus', onFocus);
            window.removeEventListener('blur', onBlur);
        };
    }, []);

    useEffect(() => {
        if (!isWindowFocused) {
            // Stop tile/network activity when window loses focus.
            geoJsonOverlayCleanupRef.current?.();
            geoJsonOverlayCleanupRef.current = null;
            osdViewerRef.current?.destroy();
            osdViewerRef.current = null;
            setViewerEpoch(0);
        } else if (viewDetailsModal?.tiffId) {
            setWsiViewerStatus('loading');
        }
    }, [isWindowFocused, viewDetailsModal]);

    useEffect(() => {
        if (!viewDetailsModal || !osdContainerEl || !iiifInfoUrl) {
            geoJsonOverlayCleanupRef.current?.();
            geoJsonOverlayCleanupRef.current = null;
            osdViewerRef.current?.destroy();
            osdViewerRef.current = null;
            setViewerEpoch(0);
            return;
        }
        if (!isWindowFocused) return;
        const el = osdContainerEl;
        let cancelled = false;

        (async () => {
            try {
                const abortCtrl = new AbortController();
                iiifInfoAbortRef.current = abortCtrl;
                const res = await AuthService.fetchWithAuth(iiifInfoUrl, { signal: abortCtrl.signal });
                if (cancelled || !res.ok) {
                    if (!res.ok) {
                        console.error('IIIF info.json:', res.status, iiifInfoUrl);
                    }
                    if (!cancelled) setWsiViewerStatus('error');
                    return;
                }
                const iiifInfo: Record<string, unknown> = await res.json();
                if (cancelled) return;

                const authHeaders = AuthService.getAjaxAuthHeaders();
                // IIIFTileSource skopíruje vlastnosti z objektu; ajaxHeaders musia byť na TileSource aj na Viewer.
                const tileSource = { ...iiifInfo, ajaxHeaders: authHeaders };

                osdViewerRef.current?.destroy();
                geoJsonOverlayCleanupRef.current?.();
                geoJsonOverlayCleanupRef.current = null;

                const viewer = OpenSeadragon({
                    element: el,
                    prefixUrl: 'https://openseadragon.github.io/openseadragon/images/',
                    tileSources: tileSource as object,
                    loadTilesWithAjax: true,
                    ajaxHeaders: authHeaders,
                });
                osdViewerRef.current = viewer;
                setViewerEpoch((e) => e + 1);

                // Bez tohto OSD často nepošle Authorization na XHR dlaždíc (iba na info.json riešime fetchom vyššie).
                type OsdWithHeaders = {
                    setAjaxHeaders?: (h: Record<string, string>) => void;
                    addHandler: (ev: string, fn: () => void) => void;
                    world?: {
                        getItemCount: () => number;
                        getItemAt: (i: number) => {
                            setAjaxHeaders?: (h: Record<string, string>, propagate?: boolean) => void;
                        };
                    };
                };
                const v = viewer as unknown as OsdWithHeaders;
                v.setAjaxHeaders?.(authHeaders);

                const patchIiifTileUrls = () => {
                    const n = v.world?.getItemCount() ?? 0;
                    for (let i = 0; i < n; i++) {
                        const item = v.world?.getItemAt(i) as {
                            source?: { getTileUrl?: (l: number, x: number, y: number) => string; __iiifUrlEncodePatched?: boolean };
                            setAjaxHeaders?: (h: Record<string, string>, propagate?: boolean) => void;
                        };
                        item?.setAjaxHeaders?.(authHeaders, true);
                        const source = item?.source;
                        if (source?.getTileUrl && !source.__iiifUrlEncodePatched) {
                            const orig = source.getTileUrl.bind(source);
                            source.getTileUrl = (level: number, x: number, y: number) =>
                                encodeIiifTileUrlSegments(orig(level, x, y));
                            source.__iiifUrlEncodePatched = true;
                        }
                    }
                };

                v.addHandler('open', () => {
                    v.setAjaxHeaders?.(authHeaders);
                    patchIiifTileUrls();
                    if (!cancelled) setWsiViewerStatus('ready');
                });
                patchIiifTileUrls();

            } catch (err) {
                if ((err as Error).name === 'AbortError') return;
                console.error('IIIF viewer init failed:', err);
                osdViewerRef.current = null;
                if (!cancelled) setWsiViewerStatus('error');
            }
        })();

        return () => {
            cancelled = true;
            iiifInfoAbortRef.current?.abort();
            iiifInfoAbortRef.current = null;
            geoJsonOverlayCleanupRef.current?.();
            geoJsonOverlayCleanupRef.current = null;
            osdViewerRef.current?.destroy();
            osdViewerRef.current = null;
            setViewerEpoch(0);
        };
    }, [iiifInfoUrl, viewDetailsModal, osdContainerEl, isWindowFocused]);

    // GeoJSON overlay nad WSI (rovnaké súradnice ako QuPath – pixle plného rozlíšenia)
    useEffect(() => {
        const viewer = osdViewerRef.current;
        const el = osdContainerRef.current;
        if (!viewer || !el || !viewerTiffId || !showGeoJsonOverlay || viewerEpoch === 0) {
            geoJsonOverlayCleanupRef.current?.();
            geoJsonOverlayCleanupRef.current = null;
            if (!showGeoJsonOverlay || viewerEpoch === 0) setOverlayHint(null);
            return;
        }

        let cancelled = false;
        const pathSegs = viewerTiffId.split('/').map((s) => encodeURIComponent(s));
        const url =
            `${apiHost}/ikem_api/geojson-overlay/${pathSegs.join('/')}` +
            `?variant=${encodeURIComponent(overlayVariant)}`;

        (async () => {
            try {
                const abortCtrl = new AbortController();
                geoJsonAbortRef.current = abortCtrl;
                const res = await AuthService.fetchWithAuth(url, { signal: abortCtrl.signal });
                if (cancelled) return;
                if (!res.ok) {
                    setOverlayHint(
                        res.status === 404
                            ? `Pre tento TIFF nie je GeoJSON variant '${overlayVariant}'.`
                            : `GeoJSON sa nepodarilo načítať (${res.status}).`
                    );
                    return;
                }
                const fc = (await res.json()) as GeoJsonOverlayCollection;
                if (cancelled || !osdViewerRef.current) return;
                geoJsonOverlayCleanupRef.current?.();
                geoJsonOverlayCleanupRef.current = attachGeoJsonOverlay(osdViewerRef.current, el, fc);
                setOverlayHint(
                    fc.features?.length
                        ? `Overlay (${overlayVariant}): ${fc.features.length} objektov`
                        : 'GeoJSON je prázdny.'
                );
            } catch (e) {
                if ((e as Error).name === 'AbortError') return;
                console.error('GeoJSON overlay:', e);
                if (!cancelled) setOverlayHint('Chyba pri načítaní GeoJSON.');
            }
        })();

        return () => {
            cancelled = true;
            geoJsonAbortRef.current?.abort();
            geoJsonAbortRef.current = null;
        };
    }, [viewerEpoch, viewerTiffId, showGeoJsonOverlay, overlayVariant, apiHost]);

    return (
        <>
            <div className="page-container">
                {viewDetailsModal ? (
                    <div
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="view-details-title"
                        aria-describedby="view-details-findings"
                        className="table-popup-backdrop"
                        onMouseDown={closeViewDetailsModal}
                    >
                        <div
                            role="document"
                            onMouseDown={(e) => e.stopPropagation()}
                            className="table-popup table-popup--wsi"
                        >
                            <header className="table-popup-header table-popup-header--wsi">
                                <div className="table-popup-header-leading" aria-hidden="true">
                                    <span className="table-popup-header-icon-wrap">
                                        <svg
                                            xmlns="http://www.w3.org/2000/svg"
                                            viewBox="0 0 24 24"
                                            fill="none"
                                            stroke="currentColor"
                                            strokeWidth="2"
                                            strokeLinecap="round"
                                            strokeLinejoin="round"
                                            className="table-popup-header-icon"
                                            aria-hidden="true"
                                        >
                                            <path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z" />
                                            <path d="M2.6 11.08 12 15l9.4-3.92" />
                                            <path d="M2.6 16.08 12 20l9.4-3.92" />
                                        </svg>
                                    </span>
                                    <span className="table-popup-header-badge">WSI</span>
                                </div>
                                <div className="table-popup-header-title-block">
                                    <h2 id="view-details-title" className="table-popup-header-heading">
                                        {viewDetailsModal.title}
                                    </h2>
                                    <p className="table-popup-header-subtitle table-popup-header-subtitle--file">
                                        {viewDetailsModal.wsiName}
                                    </p>
                                </div>
                                <button
                                    ref={viewDetailsCloseRef}
                                    type="button"
                                    className="table-popup-close"
                                    onClick={closeViewDetailsModal}
                                    aria-label="Zavrieť okno"
                                >
                                    <svg
                                        xmlns="http://www.w3.org/2000/svg"
                                        viewBox="0 0 24 24"
                                        fill="none"
                                        stroke="currentColor"
                                        strokeWidth="2"
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                        aria-hidden="true"
                                    >
                                        <path d="M18 6 6 18" />
                                        <path d="m6 6 12 12" />
                                    </svg>
                                </button>
                            </header>

                            <section
                                id="view-details-findings"
                                className="table-popup-findings"
                            >
                                <h3 className="table-popup-findings-label">Findings</h3>
                                <p className="table-popup-findings-text">{viewDetailsModal.body}</p>
                            </section>

                            <div
                                className="table-popup-wsi-toolbar"
                                role="group"
                                aria-label="Nastavenia zobrazenia"
                            >
                                <div className="table-popup-wsi-toggle-row">
                                    <input
                                        id="geojson-overlay-toggle"
                                        className="table-popup-wsi-toggle-input"
                                        type="checkbox"
                                        checked={showGeoJsonOverlay}
                                        onChange={(e) => setShowGeoJsonOverlay(e.target.checked)}
                                        disabled={!viewDetailsModal.tiffId}
                                    />
                                    <label
                                        htmlFor="geojson-overlay-toggle"
                                        className={`table-popup-wsi-toggle-label ${!viewDetailsModal.tiffId ? 'is-disabled' : ''}`}
                                    >
                                        GeoJSON overlay
                                    </label>
                                    {overlayHint ? (
                                        <span className="table-popup-wsi-hint-pill" role="status">
                                            {overlayHint}
                                        </span>
                                    ) : null}
                                </div>
                                <div className="table-popup-wsi-toggle-row">
                                    <label className="model-select-label" htmlFor="geojson-overlay-variant">
                                        Overlay variant:
                                    </label>
                                    <select
                                        id="geojson-overlay-variant"
                                        className="model-select-inline"
                                        value={overlayVariant}
                                        onChange={(e) => setOverlayVariant(e.target.value as OverlayVariant)}
                                        disabled={!viewDetailsModal.tiffId}
                                    >
                                        <option value="resnet">ResNet</option>
                                        <option value="attention">Attention</option>
                                    </select>
                                </div>
                                {!viewDetailsModal.tiffId ? (
                                    <p className="table-popup-wsi-toolbar-hint">
                                        Overlay je dostupný po pripojení k platnému TIFFu.
                                    </p>
                                ) : null}
                            </div>

                            <div className="table-popup-wsi-viewport-wrap">
                                {viewDetailsModal.tiffId ? (
                                    <>
                                        {(wsiViewerStatus === 'loading' || wsiViewerStatus === 'idle') && (
                                            <div className="table-popup-wsi-loading" role="status" aria-live="polite">
                                                <div className="table-popup-wsi-loading-card">
                                                    <span className="table-popup-wsi-spinner" aria-hidden="true" />
                                                    <span className="table-popup-wsi-loading-title">
                                                        Načítavam snímku…
                                                    </span>
                                                    <span className="table-popup-wsi-loading-sub">
                                                        Pripájam sa k IIIF na serveri
                                                    </span>
                                                </div>
                                            </div>
                                        )}
                                        {wsiViewerStatus === 'error' && (
                                            <div className="table-popup-wsi-error" role="alert">
                                                <span className="table-popup-wsi-error-icon" aria-hidden="true">
                                                    <svg
                                                        xmlns="http://www.w3.org/2000/svg"
                                                        viewBox="0 0 24 24"
                                                        fill="none"
                                                        stroke="currentColor"
                                                        strokeWidth="2"
                                                    >
                                                        <circle cx="12" cy="12" r="10" />
                                                        <path d="M12 8v4" />
                                                        <path d="M12 16h.01" />
                                                    </svg>
                                                </span>
                                                <div>
                                                    <strong>Snímku sa nepodarilo zobraziť</strong>
                                                    <p className="table-popup-wsi-error-text">
                                                        Skontrolujte sieť alebo oprávnenia. IIIF odpoveď z backendu
                                                        zlyhala.
                                                    </p>
                                                </div>
                                            </div>
                                        )}
                                        <div
                                            ref={bindOsdContainer}
                                            className={`card table-popup-wsi-viewport ${wsiViewerStatus === 'ready' ? 'table-popup-wsi-viewport--visible' : ''}`}
                                            aria-hidden={wsiViewerStatus !== 'ready'}
                                        />
                                    </>
                                ) : (
                                    <div className="table-popup-wsi-empty" role="status">
                                        <span className="table-popup-wsi-empty-icon" aria-hidden="true">
                                            <svg
                                                xmlns="http://www.w3.org/2000/svg"
                                                viewBox="0 0 24 24"
                                                fill="none"
                                                stroke="currentColor"
                                                strokeWidth="1.75"
                                            >
                                                <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
                                                <circle cx="12" cy="13" r="3" />
                                            </svg>
                                        </span>
                                        <strong>Žiadny TIFF pre tento názov</strong>
                                        <p className="table-popup-wsi-empty-text">
                                            Súbor sa nenašiel v zozname z backendu alebo ešte len načítava. Skúste
                                            obnoviť stránku alebo upraviť mapovanie názvu.
                                        </p>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                ) : null}
                <section className="analysis-overview">
                    <h2 className="analysis-overview-title">Analysis Results</h2>
                    <p className="analysis-overview-subtitle">
                        View and manage your medical imaging analysis results
                    </p>
                    <div className="analysis-overview-grid">
                        <article className="analysis-overview-card">
                            <div className="analysis-overview-icon" aria-hidden="true">✓</div>
                            <div>
                                <p className="analysis-overview-label">Completed Analyses</p>
                                <p className="analysis-overview-value">{completedAnalysesCount}</p>
                            </div>
                        </article>
                        <article className="analysis-overview-card">
                            <div className="analysis-overview-icon" aria-hidden="true">↗</div>
                            <div>
                                <p className="analysis-overview-label">Average Accuracy</p>
                                <p className="analysis-overview-value">{averageAccuracyLabel}</p>
                            </div>
                        </article>
                        <article className="analysis-overview-card">
                            <div className="analysis-overview-icon" aria-hidden="true">!</div>
                            <div>
                                <p className="analysis-overview-label">Pending Results</p>
                                <p className="analysis-overview-value">{pendingResultsCount}</p>
                            </div>
                        </article>
                    </div>
                </section>
                <div className="table-container">
                    <div className="table-controls">
                        <div className="search-section">
                            <svg className="search-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                                <path d="M21 21L15 15M17 10C17 13.866 13.866 17 10 17C6.13401 17 3 13.866 3 10C3 6.13401 6.13401 3 10 3C13.866 3 17 6.13401 17 10Z" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                            </svg>
                            <input
                                type="text"
                                placeholder="Search results by name"
                                value={searchTerm}
                                onChange={(e) => setSearchTerm(e.target.value)}
                                className="search-input"
                            />
                        </div>
                        <div className="action-section" role="group" aria-label="Priority filters">
                            <button
                                className={`priority-filter-button ${priorityFilter === 'all' ? 'is-active' : ''}`}
                                onClick={() => setPriorityFilter('all')}
                                type="button"
                            >
                                All
                            </button>
                            <button
                                className={`priority-filter-button ${priorityFilter === 'high' ? 'is-active' : ''}`}
                                onClick={() => setPriorityFilter('high')}
                                type="button"
                            >
                                High Priority
                            </button>
                            <button
                                className={`priority-filter-button ${priorityFilter === 'medium' ? 'is-active' : ''}`}
                                onClick={() => setPriorityFilter('medium')}
                                type="button"
                            >
                                Medium Priority
                            </button>
                            <button
                                className={`priority-filter-button ${priorityFilter === 'low' ? 'is-active' : ''}`}
                                onClick={() => setPriorityFilter('low')}
                                type="button"
                            >
                                Low Priority
                            </button>
                        </div>
                    </div>
                </div>

                {filteredWsiAnalysisCards.map((card) => (
                    <div className="table-body table-container" key={card.tiffId}>
                        <div className="table-header">
                            <div className="table-top">
                                <div>
                                    <h3 className="table-name">{card.wsiName}</h3>
                                    <div className="table-date">
                                        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                            <path d="M8 2v4" />
                                            <path d="M16 2v4" />
                                            <rect width="18" height="18" x="3" y="4" rx="2" />
                                            <path d="M3 10h18" />
                                        </svg>
                                        <span>{formatWsiUploadDate(card.uploadedAt)}</span>
                                    </div>
                                </div>
                                <div>
                                    <div className="table-rate">-</div>
                                    <div className="table-accuracy">Accuracy</div>
                                </div>
                            </div>
                            <div className="table-info">
                                <span className="table-status">
                                    {card.status === 'pending'
                                        ? 'Pending'
                                        : card.status === 'error'
                                            ? 'Error'
                                            : 'Complete'}
                                </span>
                                <span className="table-priority">
                                    Priority {card.priority.charAt(0).toUpperCase() + card.priority.slice(1)}
                                </span>
                            </div>
                        </div>
                        <div className="table-middle">
                            <h4>Findings</h4>
                            <p>{card.findings}</p>
                        </div>
                        <div className="table-footer">
                            <button
                                className="table-footer-button"
                                onClick={() => openViewDetails(card, 'WSI Details')}
                            >
                                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                    <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
                                    <circle cx="12" cy="12" r="3" />
                                </svg>
                                View Details
                            </button>
                            <button
                                className="table-footer-button"
                                onClick={() => handleDownloadResults(card.tiffId)}
                            >
                                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                                    <polyline points="7 10 12 15 17 10" />
                                    <line x1="12" x2="12" y1="15" y2="3" />
                                </svg>
                                Download results
                            </button>
                        </div>
                    </div>
                ))}
            </div >
            <Footer />
        </>
    );
}

export default GeoJSONList; 