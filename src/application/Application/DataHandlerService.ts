import { AuthService } from "./AuthService";
import { NotificationService } from "./NotificationService";
import { DataPreparationService } from "./DataPreparationService";
import {
    CellModelListResponse,
    PredictionResponse,
    TaskStatusResponse,
    TiffFileResponse
} from "../Domain/Response";
import { AuthService } from './AuthService';
import { NotificationService } from './NotificationService';

interface ProcessingTask {
    taskId: string;
    recordIds: string[];
    startTime: number;
}

export interface UploadProgressState {
    stage: 'validating' | 'uploading' | 'success' | 'error';
    percent?: number;
    etaSeconds?: number;
}

export class DataHandlerService extends DataPreparationService{
    private activeUploadXhr: XMLHttpRequest | null = null;
    private static readonly CELL_MODELS_CACHE_PREFIX = 'cellModelsCache:';

    constructor() {
        super();
    }

    /** Validate that the file is a ZIP containing only .tif/.tiff entries. */
    private async validateZipFile(file: File): Promise<{ isValid: boolean; message: string }> {
        if (!file.name.toLowerCase().endsWith('.zip')) {
            return { isValid: false, message: 'Please select a ZIP file' };
        }
        // Fix zip upload and validation
        try {
            const JSZip = (await import('jszip')).default;
            const zip = await JSZip.loadAsync(file);
            
            const isIgnoredSystemFile = (filename: string): boolean => {
                const normalized = filename.replace(/\\/g, '/');
                const parts = normalized.split('/');
                const baseName = parts[parts.length - 1];

                return (
                    parts.includes('__MACOSX') ||
                    baseName === '.DS_Store' ||
                    baseName === 'Thumbs.db' ||
                    baseName.startsWith('._')
                );
            };

            // TODO: Implement more file types to be processed
            const hasInvalidFiles = Object.keys(zip.files).some(filename => {
                const lowercaseFile = filename.toLowerCase();
                return (
                    !filename.endsWith('/') && // Skip directories
                    !isIgnoredSystemFile(filename) &&
                    !lowercaseFile.endsWith('.tif') &&
                    !lowercaseFile.endsWith('.tiff')
                );
            });

            if (hasInvalidFiles) {
                return { 
                    isValid: false, 
                    message: 'ZIP file can only contain .tif or .tiff files' 
                };
            }

            return { isValid: true, message: 'File is valid' };
        } catch (error) {
            console.error('Invalid ZIP file format: ', error);
            return { isValid: false, message: 'Invalid ZIP file format' };
        }
    }

    public async handleZipData(
        fileInputElement: HTMLInputElement | null,
        onProgressUpdate: (state: UploadProgressState) => void
    ) {
        const file = fileInputElement?.files?.[0];
        if (!file) return;

        onProgressUpdate({
            stage: 'validating',
        });
        const validation = await this.validateZipFile(file);
        if (!validation.isValid) {
            onProgressUpdate({
                stage: 'error',
            });
            NotificationService.addNotification({
                message: validation.message,
                type: 'error'
            });
            return;
        }

        var filedata = new FormData();
        filedata.append('zipFolder', file);
        
        try {
            onProgressUpdate({
                stage: 'uploading',
                percent: 0
            });

            NotificationService.addNotification({
                message: `Uploading ${file.name}...`,
                type: 'info'
            });

            const response = await this.uploadZipWithProgress(filedata, onProgressUpdate);

            if (response.ok) {
                onProgressUpdate({
                    stage: 'success',
                    percent: 100,
                    etaSeconds: 0
                });
                NotificationService.addNotification({
                    message: `${file.name} was uploaded successfully`,
                    type: 'success'
                });
                // Todo: Remove or implement logger such as sentry
                // console.log("File Uploaded Succsesfully");            
            }
        } catch (error) {
            const isAborted = error instanceof Error && error.message === 'Upload aborted';
            onProgressUpdate({
                stage: 'error',
            });
            NotificationService.addNotification({
                message: isAborted
                    ? `Upload of ${file.name} was cancelled`
                    : `Error uploading ${file.name}: ${error instanceof Error ? error.message : 'Unknown error'}`,
                type: isAborted ? 'info' : 'error'
            });
            // Todo: Remove or implement logger such as sentry
            // console.error('Error uploading file:', error);
        }
    }

    private uploadZipWithProgress(
        formData: FormData,
        onProgressUpdate: (state: UploadProgressState) => void
    ): Promise<Response> {
        return new Promise((resolve, reject) => {
            const xhr = new XMLHttpRequest();
            this.activeUploadXhr = xhr;
            const url = `${process.env.REACT_APP_FAST_API_HOST}/ikem_api/upload_zip`;
            const token = localStorage.getItem('access_token');
            const startTime = Date.now();
            let smoothedSpeed = 0;
            const alpha = 0.2;

            xhr.open('POST', url);
            if (token) {
                xhr.setRequestHeader('Authorization', `Bearer ${token}`);
            }

            xhr.upload.onprogress = (event) => {
                if (!event.lengthComputable) {
                    return;
                }

                const elapsedSec = Math.max((Date.now() - startTime) / 1000, 0.001);
                const instantSpeed = event.loaded / elapsedSec;
                smoothedSpeed = smoothedSpeed === 0
                    ? instantSpeed
                    : smoothedSpeed * (1 - alpha) + instantSpeed * alpha;
                const remainingBytes = Math.max(event.total - event.loaded, 0);
                const etaSeconds = smoothedSpeed > 0 ? remainingBytes / smoothedSpeed : undefined;
                const percent = Math.min((event.loaded / event.total) * 100, 100);

                onProgressUpdate({
                    stage: 'uploading',
                    percent,
                    etaSeconds
                });
            };

            xhr.onload = async () => {
                this.activeUploadXhr = null;
                const headers = new Headers();
                xhr
                    .getAllResponseHeaders()
                    .trim()
                    .split(/[\r\n]+/)
                    .forEach(line => {
                        if (!line) return;
                        const parts = line.split(': ');
                        const header = parts.shift();
                        if (header) {
                            headers.append(header, parts.join(': '));
                        }
                    });

                const response = new Response(xhr.response, {
                    status: xhr.status,
                    statusText: xhr.statusText,
                    headers
                });

                if (xhr.status === 401) {
                    localStorage.removeItem('access_token');
                    localStorage.removeItem('isAuthenticated');
                    const returnPath = window.location.pathname + window.location.search;
                    sessionStorage.setItem('loginRedirect', returnPath);
                    window.location.href = '/login';
                    reject(new Error('Unauthorized'));
                    return;
                }

                if (response.ok) {
                    localStorage.setItem('lastActivity', Date.now().toString());
                }

                resolve(response);
            };

            xhr.onerror = () => {
                this.activeUploadXhr = null;
                reject(new Error('Network error during upload'));
            };
            xhr.onabort = () => {
                this.activeUploadXhr = null;
                reject(new Error('Upload aborted'));
            };
            xhr.send(formData);
        });
    }

    public cancelCurrentUpload() {
        if (this.activeUploadXhr) {
            this.activeUploadXhr.abort();
            this.activeUploadXhr = null;
        }
    }

    /** Fetch list of TIFF files from the API. */
    public async getTiffFiles(): Promise<TiffFileResponse> {
        try {
            const response = await AuthService.fetchWithAuth(
                `${process.env.REACT_APP_FAST_API_HOST}/ikem_api/get-tiff-files`
            );
            if (!response.ok) {
                throw new Error('Failed to fetch TIFF files');
            }
            return await response.json();
        } catch (error) {
            console.error('Error fetching TIFF files:', error);
            throw error;
        }
    }

    public async predictStructure(
        selectedIds: string[],
        modelName: string,
        cellModelId?: string
    ): Promise<PredictionResponse> {
        try {
            const integerIds = selectedIds.map(id => id.substring(0, id.lastIndexOf('.')));
            const payload: { tiff_ids: string[]; model_name: string; cell_model_id?: string } = {
                tiff_ids: integerIds,
                model_name: modelName
            };
            if (cellModelId) {
                payload.cell_model_id = cellModelId;
            }
            const response = await AuthService.fetchWithAuth(
                `${process.env.REACT_APP_FAST_API_HOST}/ikem_api/predict_structure`,
                {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify(payload),
                }
            );

            if (!response.ok) {
                console.log(response);
                throw new Error('Failed to start prediction');
            }

            return await response.json();
        } catch (error) {
            console.error('Error starting prediction:', error);
            throw error;
        }
    }

    public async getPredictStructureCellModels(modelName: string = 'iedl'): Promise<CellModelListResponse> {
        try {
            const cacheKey = `${DataHandlerService.CELL_MODELS_CACHE_PREFIX}${modelName}`;
            const cached = localStorage.getItem(cacheKey);
            if (cached) {
                return JSON.parse(cached) as CellModelListResponse;
            }

            const response = await AuthService.fetchWithAuth(
                `${process.env.REACT_APP_FAST_API_HOST}/ikem_api/predict_structure/cell-models?model_name=${encodeURIComponent(modelName)}`
            );
            if (!response.ok) {
                throw new Error('Failed to fetch available cell models');
            }
            const payload = await response.json();
            localStorage.setItem(cacheKey, JSON.stringify(payload));
            return payload;
        } catch (error) {
            console.error('Error fetching cell models:', error);
            throw error;
        }
    }

    public clearCellModelsCache() {
        Object.keys(localStorage)
            .filter(key => key.startsWith(DataHandlerService.CELL_MODELS_CACHE_PREFIX))
            .forEach(key => localStorage.removeItem(key));
    }

    public async checkTaskStatus(taskId: string): Promise<TaskStatusResponse> {
        try {
            const response = await AuthService.fetchWithAuth(
                `${process.env.REACT_APP_FAST_API_HOST}/ikem_api/task-status/${taskId}`
            );
            
            if (!response.ok) {
                throw new Error('Failed to fetch task status');
            }
            
            const data = await response.json();
            console.log('Task status response:', data);
            return data;
        } catch (error) {
            console.error('Error checking task status:', error);
            throw error;
        }
    }

    /** Download GeoJSON file for the given id and type (tissue or cell). */
    public async downloadGeoJSON(id: string, type: "tissue" | "cell"): Promise<void> {
        try {
            // id = id.split('mask_')[1].split('.')[0];
            const response = await AuthService.fetchWithAuth(
                `${process.env.REACT_APP_FAST_API_HOST}/ikem_api/download_geojson/${id}?type=${type}`
            );
            if (!response.ok) {
                throw new Error('Failed to download GeoJSON file');
            }
            
            const blob = await response.blob();
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = id;
            document.body.appendChild(a);
            a.click();
            window.URL.revokeObjectURL(url);
            document.body.removeChild(a);
        } catch (error) {
            console.error('Error downloading GeoJSON file:', error);
            throw error;
        }
    }

    public async downloadWsiResults(tiffId: string): Promise<void> {
        try {
            const response = await AuthService.fetchWithAuth(
                `${process.env.REACT_APP_FAST_API_HOST}/ikem_api/download-results/${encodeURIComponent(tiffId)}`
            );
            if (!response.ok) {
                throw new Error('Failed to download WSI results');
            }

            const blob = await response.blob();
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `${tiffId.replace(/\.[^/.]+$/, '').replace(/[\\/]/g, '_')}_results.zip`;
            document.body.appendChild(a);
            a.click();
            window.URL.revokeObjectURL(url);
            document.body.removeChild(a);
        } catch (error) {
            console.error('Error downloading WSI results:', error);
            throw error;
        }
    }

    public getStoredTasks(): ProcessingTask[] {
        const tasks = localStorage.getItem('processingTasks');
        return tasks ? JSON.parse(tasks) : [];
    }

    /** Persist a processing task to localStorage. */
    public storeTask(taskId: string, recordIds: string[]): void {
        const tasks = this.getStoredTasks();
        tasks.push({
            taskId,
            recordIds,
            startTime: Date.now()
        });
        localStorage.setItem('processingTasks', JSON.stringify(tasks));
    }

    /** Remove a task from persisted processing tasks. */
    public removeTask(taskId: string): void {
        const tasks = this.getStoredTasks().filter(task => task.taskId !== taskId);
        localStorage.setItem('processingTasks', JSON.stringify(tasks));
    }

    /** Delete TIFF and related data for the given id via API. */
    public async deleteTiffData(id: string): Promise<void> {
        try {
            id = id.split('.')[0];
            const response = await AuthService.fetchWithAuth(
                `${process.env.REACT_APP_FAST_API_HOST}/ikem_api/clear-tiff-data/${id}`,
                {
                    method: 'DELETE'
                }
            );
            
            if (!response.ok) {
                throw new Error('Failed to delete TIFF data');
            }
        } catch (error) {
            console.error('Error deleting TIFF data:', error);
            throw error;
        }
    }

}