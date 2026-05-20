export interface TiffFileResponse {
    tiff_files: {
      id: string;
      last_modified: string;
      size_bytes: number;
    }[];
}

export interface GeoJSONFileResponse {
    geojson_files: {
      id: string;
      last_modified: string;
      size_bytes: number;
    }[];
}

export interface PredictionResponse {
    message: string;
    task_id: string;
}

export interface CellModelOption {
    id: string;
    arch: string;
    checkpoint: string;
    is_default: boolean;
}

export interface CellModelListResponse {
    model_name: string;
    cell_models: CellModelOption[];
}

export interface TaskStatusResponse {
    status: string;
    task_id: string;
}