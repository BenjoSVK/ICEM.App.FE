import { useState, useRef } from "react";
import { useNavigate } from "react-router-dom";
import "./LoadData.css";
import { DataHandlerService, UploadProgressState } from "../../application/Application/DataHandlerService";
import UploadFileIcon from "@mui/icons-material/UploadFile";
import InfoIcon from "@mui/icons-material/Info";

function LoadData() {
  const navigate = useNavigate();
  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);
  const [selectedFileSize, setSelectedFileSize] = useState<string | null>(null);
  const [progressPercent, setProgressPercent] = useState(0);
  const [etaText, setEtaText] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [isUploaded, setIsUploaded] = useState(false);
  const [isUploadFailed, setIsUploadFailed] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dataServiceRef = useRef(new DataHandlerService());

  const formatFileSize = (bytes: number) => {
    if (bytes >= 1024 * 1024 * 1024) {
      return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    }
    if (bytes >= 1024 * 1024) {
      return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
    }
    if (bytes >= 1024) {
      return `${(bytes / 1024).toFixed(1)} KB`;
    }
    return `${bytes} B`;
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = e.target.files?.[0];
    setSelectedFileName(selectedFile?.name ?? null);
    setSelectedFileSize(selectedFile ? formatFileSize(selectedFile.size) : null);
    setIsUploaded(false);
    setIsUploadFailed(false);
    setIsUploading(false);
    setProgressPercent(0);
    setEtaText(null);
  };

  const formatEta = (seconds: number) => {
    if (!Number.isFinite(seconds) || seconds < 0) return "Calculating...";
    if (seconds < 60) return `${Math.ceil(seconds)}s`;
    const minutes = Math.floor(seconds / 60);
    const remainder = Math.ceil(seconds % 60);
    return `${minutes}m ${remainder}s`;
  };

  const handleUpload = async () => {
    setIsUploaded(false);
    setIsUploadFailed(false);
    setIsUploading(true);
    setProgressPercent(0);
    setEtaText("Calculating...");

    await dataServiceRef.current.handleZipData(fileInputRef.current, (state: UploadProgressState) => {

      if (state.stage === "validating") {
        setIsUploading(false);
        setProgressPercent(0);
        setEtaText(null);
      }

      if (state.stage === "uploading") {
        setIsUploading(true);
        setProgressPercent(state.percent ?? 0);
        setEtaText(
          typeof state.etaSeconds === "number"
            ? formatEta(state.etaSeconds)
            : "Calculating..."
        );
      }

      if (state.stage === "success") {
        setIsUploading(false);
        setProgressPercent(100);
        setEtaText("0s");
        setIsUploadFailed(false);
        setIsUploaded(true);
      }

      if (state.stage === "error") {
        setIsUploading(false);
        setEtaText(null);
        setProgressPercent(0);
        setIsUploadFailed(true);
      }
    });
  };

  const handleCancelUpload = () => {
    dataServiceRef.current.cancelCurrentUpload();
    setIsUploading(false);
    setEtaText(null);
    setProgressPercent(0);
    setIsUploaded(false);
    setIsUploadFailed(true);
  };

  const handleUploadAnother = () => {
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
      fileInputRef.current.click();
    }
  };

  const handleUploadBoxClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    // Prevent double-open when clicking the label that already targets the input.
    if (target.closest("label[for='LoadData-folderSelector']")) {
      return;
    }
    if (!selectedFileName) {
      fileInputRef.current?.click();
    }
  };

  return (
    <div className="page-container">
      <div className="LoadData-box">
        <div className="LoadData-header">
          <h1>Upload Medical Images</h1>
          <p className="LoadData-description">
            Securely upload whole slide images for professional analysis.
            <br />
            We support TIFF format in ZIP archives.
          </p>
        </div>

        <div className="LoadData-uploadSection">
          {<div className="LoadData-requirements">
            <h3><InfoIcon className="LoadData-infoIcon" /> Upload Requirements</h3>
            <ul>
              <li>File must be in ZIP format</li>
              {/* <li>Maximum file size: 500MB</li> */}
              <li>Supported image formats: TIFF</li>
              {/* <li>All images must be in the root of the ZIP file</li> */}
            </ul>
          </div>}

          <div
            className={`LoadData-uploadBox ${!selectedFileName ? "LoadData-uploadBoxClickable" : ""}`}
            onClick={handleUploadBoxClick}
          >
            <input
              ref={fileInputRef}
              id="LoadData-folderSelector"
              type="file"
              accept=".zip"
              onChange={handleFileChange}
            />

            {!selectedFileName ? (
              <div className="LoadData-dropzoneIntro">
                <h3>Upload Medical Data</h3>
                <p>Drag and drop your ZIP file here, or click to browse</p>
                <label
                  htmlFor="LoadData-folderSelector"
                  className="LoadData-folderLabel"
                >
                  Select ZIP File
                </label>
              </div>
            ) : (
              <>
                {isUploaded && (
                  <div className="LoadData-uploadSuccessHeader">
                    <h3>Upload successful</h3>
                    <p>Your file has been uploaded successfully and is being processed.</p>
                  </div>
                )}
                {isUploadFailed && (
                  <div className="LoadData-uploadFailedHeader">
                    <h3>Upload failed</h3>
                    <p>The upload was cancelled or failed. Please try again.</p>
                  </div>
                )}
                <div className="LoadData-selectedFileRow">
                  <UploadFileIcon className="LoadData-selectedFileIcon" />
                  <div className="LoadData-selectedFileText">
                    <h3 className="LoadData-selectedFileName">{selectedFileName}</h3>
                    <p className="LoadData-selectedFileSize">{selectedFileSize}</p>
                  </div>
                </div>

                {!isUploading && !isUploaded && !isUploadFailed && (
                  <button
                    className="LoadData-button LoadData-uploadZipButton"
                    onClick={handleUpload}
                  >
                    Upload zip
                  </button>
                )}
              </>
            )}

            {isUploading && (
              <div className="LoadData-progressWrapper">
                <div className="LoadData-progressTopRow">
                  <span className="LoadData-progressUploading">Uploading...</span>
                  <span>{Math.round(progressPercent)}%</span>
                </div>
                <div className="LoadData-progressBar">
                  <div
                    className="LoadData-progressFill"
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>
                <p className="LoadData-progressEta">
                  Estimated time remaining: {etaText ?? "Calculating..."}
                </p>
                <div className="LoadData-uploadActionRow">
                  <button className="LoadData-button LoadData-uploadingButton" disabled>
                    Uploading
                    <span className="LoadData-spinner" />
                  </button>
                  <button
                    className="LoadData-button LoadData-cancelButton"
                    onClick={handleCancelUpload}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {isUploadFailed && !isUploading && (
              <div className="LoadData-postUploadActions">
                <button
                  className="LoadData-button LoadData-secondaryButton"
                  onClick={handleUpload}
                >
                  Try again
                </button>
                <button className="LoadData-button" onClick={handleUploadAnother}>
                  Choose another
                </button>
              </div>
            )}

            {isUploaded && (
              <div className="LoadData-postUploadActions">
                <button
                  className="LoadData-button LoadData-secondaryButton"
                  onClick={handleUploadAnother}
                >
                  Upload another
                </button>
                <button className="LoadData-button" onClick={() => navigate("/tiff-list")}>
                  View Results
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default LoadData;
