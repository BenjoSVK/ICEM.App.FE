import { useState, useMemo, useEffect, useRef } from 'react';
import '../styles/Table.css';
import { DataHandlerService } from '../application/Application/DataHandlerService';
import { TiffRecord } from '../application/Domain/Records';
import { CellModelOption, PredictionResponse } from '../application/Domain/Response';
import DeleteIcon from '@mui/icons-material/Delete';
import DownloadIcon from '@mui/icons-material/Download';
import Footer from '../components/layout/Footer';
import ConfirmationModal from '../components/common/ConfirmationModal';
import { NotificationService } from '../application/Application/NotificationService';

const INFERENCE_MODEL_NAME = 'iedl';

function TiffList() {
    const [records, setRecords] = useState<TiffRecord[]>([]);
    const [searchTerm, setSearchTerm] = useState('');
    const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');
    const [selectedRecords, setSelectedRecords] = useState<string[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [pollingTasks, setPollingTasks] = useState<Set<string>>(new Set());
    const [cellModelOptions, setCellModelOptions] = useState<CellModelOption[]>([]);
    const [selectedCellModelId, setSelectedCellModelId] = useState<string>('');
    const dataService = new DataHandlerService();
    const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
    const [recordToDelete, setRecordToDelete] = useState<string | null>(null);
    const [completedTasks, setCompletedTasks] = useState<Set<string>>(new Set());
    const pollingIntervalsRef = useRef<{ [taskId: string]: ReturnType<typeof setInterval> }>({});
    const formatCellModelLabel = (modelId: string): string =>
        modelId
            .replace(/^cell-/, '')
            .replace(/-v\d+$/i, '')
            .split('-')
            .map(part => (part.length ? part[0].toUpperCase() + part.slice(1) : part))
            .join(' ');

    // Load records and check for existing tasks
    useEffect(() => {
        const fetchTiffFilesAndModels = async () => {
            try {
                const response = await dataService.getTiffFiles();
                const storedTasks = dataService.getStoredTasks();

                const formattedRecords: TiffRecord[] = response.tiff_files.map(file => {
                    const storedTask = storedTasks.find(task => task.recordIds.includes(file.id));
                    return {
                        id: file.id,
                        name: `${file.id}`,
                        date: file.last_modified,
                        size: `${(file.size_bytes).toFixed(2)} MB`,
                        status: storedTask ? 'Processing' : 'Ready',
                        taskId: storedTask?.taskId
                    };
                });

                setRecords(formattedRecords);

                // Only add tasks that are in Processing state
                const processingTasks = new Set(
                    formattedRecords
                        .filter(record => record.status === 'Processing')
                        .map(record => record.taskId)
                        .filter((taskId): taskId is string => taskId !== undefined)
                );
                setPollingTasks(processingTasks);

                try {
                    const modelResponse = await dataService.getPredictStructureCellModels(INFERENCE_MODEL_NAME);
                    const availableCellModels = modelResponse.cell_models || [];
                    setCellModelOptions(availableCellModels);

                    const defaultCellModel = availableCellModels.find(model => model.is_default);
                    if (defaultCellModel) {
                        setSelectedCellModelId(defaultCellModel.id);
                    } else if (availableCellModels.length > 0) {
                        setSelectedCellModelId(availableCellModels[0].id);
                    }
                } catch (error) {
                    console.error('Error fetching cell models:', error);
                }
            } catch (error) {
                console.error('Error fetching TIFF files:', error);
            } finally {
                setIsLoading(false);
            }
        };

        fetchTiffFilesAndModels();
    }, []);

    // Status polling effect: start polling for each Processing record, keep intervals in ref so completing one task doesn't stop others
    useEffect(() => {
        isMountedRef.current = true;
        const taskIdsToPoll = new Set(
            records
                .filter(record => record.status === 'Processing' && record.taskId)
                .map(record => record.taskId as string)
        );

        taskIdsToPoll.forEach(taskId => {
            if (!pollingIntervalsRef.current[taskId]) {
                pollingIntervalsRef.current[taskId] = startPolling(taskId);
            }
        });

        // Clear only intervals for tasks that are no longer in the set
        const currentIntervals = pollingIntervalsRef.current;
        Object.keys(currentIntervals).forEach(taskId => {
            if (!taskIdsToPoll.has(taskId)) {
                clearInterval(currentIntervals[taskId]);
                delete pollingIntervalsRef.current[taskId];
            }
        });

        return () => {
            isMountedRef.current = false;
            const intervals = pollingIntervalsRef.current;
            Object.keys(intervals).forEach(taskId => {
                clearInterval(intervals[taskId]);
            });
            pollingIntervalsRef.current = {};
        };
    }, [records, pollingTasks.size]);

    const filteredAndSortedRecords = useMemo(() => {
        return records
            .filter(record =>
                record.name.toLowerCase().includes(searchTerm.toLowerCase()) &&
                !record.name.startsWith('.')
            )
            .sort((a, b) => {
                const dateA = new Date(a.date).getTime();
                const dateB = new Date(b.date).getTime();
                return sortDirection === 'asc' ? dateA - dateB : dateB - dateA;
            });
    }, [records, searchTerm, sortDirection]);

    const handleCheckboxChange = (id: string) => {
        setSelectedRecords(prev => {
            const newState = prev.includes(id)
                ? prev.filter(recordId => recordId !== id)  // Remove if already selected
                : [...prev, id];  // Add if not selected

            // console.log("Updated selectedRecords:", newState); TODO: Remove
            return newState;
        });
    };

    const handleSelectAll = () => {
        if (selectedRecords.length > 0) {
            // If any records are selected, clear the selection
            setSelectedRecords([]);
        } else {
            // If no records are selected, select all
            setSelectedRecords(filteredAndSortedRecords.map(record => record.id));
        }
    };

    const handleProcess = async () => {
        try {
            // console.log("Processing records:", selectedRecords); TODO: Remove
            const response: PredictionResponse = await dataService.predictStructure(
                selectedRecords,
                INFERENCE_MODEL_NAME,
                selectedCellModelId || undefined
            );

            if (response === undefined) {
                throw new Error('No response from prediction');
            } else {
                // Store task information
                dataService.storeTask(response!.task_id, selectedRecords);

                // Update only selected records with task ID and Processing status
                setRecords(prev => prev.map(record => {
                    if (selectedRecords.includes(record.id)) {
                        return {
                            ...record,
                            status: 'Processing',
                            taskId: response!.task_id
                        };
                    }
                    return record;
                }));

                // Add task to polling set and start polling
                setPollingTasks(prev => new Set(prev).add(response!.task_id));
                startPolling(response.task_id);

                setSelectedRecords([]); // Clear selection

                selectedRecords.forEach(recordId => {
                    const record = records.find(r => r.id === recordId);
                    const fileName = record ? record.name : 'Unknown file';
                    NotificationService.notifyTaskStatus(response?.task_id || '', 'Pending', fileName);
                });
            }
        } catch (error) {
            console.error('Error processing records:', error);
        }
    };

    const toggleSortDirection = () => {
        setSortDirection(prev => prev === 'asc' ? 'desc' : 'asc');
    };

    const handleDeleteClick = (id: string) => {
        setRecordToDelete(id);
        setIsDeleteModalOpen(true);
    };

    const handleDelete = async () => {
        if (recordToDelete) {
            try {
                await dataService.deleteTiffData(recordToDelete);
                setRecords(prev => prev.filter(record => record.id !== recordToDelete));
            } catch (error) {
                console.error('Error deleting TIFF data:', error);
            }
            setIsDeleteModalOpen(false);
            setRecordToDelete(null);
        }
    };

    const startPolling = (taskId: string) => {
        const pollInterval = setInterval(async () => {
            if (!isMountedRef.current) {
                clearInterval(pollInterval);
                delete pollingIntervalsRef.current[taskId];
                return;
            }
            try {
                const status = await dataService.checkTaskStatus(taskId);
                if (!isMountedRef.current) {
                    clearInterval(pollInterval);
                    delete pollingIntervalsRef.current[taskId];
                    return;
                }
                setRecords(prev => prev.map(record => {
                    if (record.taskId === taskId) {
                        let displayStatus;
                        switch (status.status) {
                            case 'Pending':
                                displayStatus = 'Processing';
                                break;
                            case 'Success':
                                displayStatus = 'Success';
                                break;
                            case 'Failed':
                                displayStatus = 'Failed';
                                break;
                            default:
                                displayStatus = 'Processing';
                        }
                        return {
                            ...record,
                            status: displayStatus
                        };
                    }
                    return record;
                }));

                if (status.status === 'Success' || status.status === 'Failed') {
                    clearInterval(pollInterval);
                    delete pollingIntervalsRef.current[taskId];
                    if (!isMountedRef.current) return;
                    dataService.removeTask(taskId);
                    setPollingTasks(prev => {
                        const newTasks = new Set(prev);
                        newTasks.delete(taskId);
                        return newTasks;
                    });
                    setCompletedTasks(prev => new Set(prev).add(taskId));

                    // Add notification
                    const record = records.find(r => r.taskId === taskId);
                    const fileName = record ? record.name : 'Unknown file';
                    NotificationService.notifyTaskStatus(taskId, status.status, fileName);
                }
            } catch (error) {
                if (isMountedRef.current) {
                    console.error('Error polling status:', error);
                } else {
                    clearInterval(pollInterval);
                    delete pollingIntervalsRef.current[taskId];
                }
            }
        }, 5000);

        return pollInterval;
    };

    // Add this useEffect to handle cleanup of completed tasks
    useEffect(() => {
        const handleBeforeUnload = () => {
            completedTasks.forEach(taskId => {
                dataService.removeTask(taskId);
            });
        };

        window.addEventListener('beforeunload', handleBeforeUnload);

        return () => {
            window.removeEventListener('beforeunload', handleBeforeUnload);
            // Clean up when component unmounts
            completedTasks.forEach(taskId => {
                dataService.removeTask(taskId);
            });
        };
    }, [completedTasks]);

    return (
        <>
            <div className="page-container">
                <div className="table-container">
                    <div className="status-legend">
                        <h3>Status Meanings:</h3>
                        <div className="status-legend-items">
                            <div className="status-legend-item">
                                <span className="status-badge status-imported">Ready</span>
                                <span>Ready for processing</span>
                            </div>
                            <div className="status-legend-item">
                                <span className="status-badge status-processing">Processing</span>
                                <span>Analysis in progress</span>
                            </div>
                            <div className="status-legend-item">
                                <span className="status-badge status-processed">Success</span>
                                <span>Analysis completed</span>
                            </div>
                            <div className="status-legend-item">
                                <span className="status-badge status-failed">Failed</span>
                                <span>Error occurred</span>
                            </div>
                        </div>
                    </div>
                    <div className="table-controls">
                        <div className="search-section">
                            <svg className="search-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                                <path d="M21 21L15 15M17 10C17 13.866 13.866 17 10 17C6.13401 17 3 13.866 3 10C3 6.13401 6.13401 3 10 3C13.866 3 17 6.13401 17 10Z" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                            </svg>
                            <input
                                type="text"
                                placeholder="Search by name"
                                value={searchTerm}
                                onChange={(e) => setSearchTerm(e.target.value)}
                                className="search-input"
                            />
                            {/* <button className="icon-button">
                                <DeleteIcon /> // Toto prerobiť, že iba ak už tam je niečo vpísane tak sa objaví ikonka na vymazanie ale nie delete ale iba simple X a implement search ak neexistuje
                            </button> */}
                        </div>
                        <div className="action-section">
                            <span className="model-select-label">Model:</span>
                            <div className="model-select-wrapper">
                                <select
                                    value={selectedCellModelId}
                                    onChange={(e) => setSelectedCellModelId(e.target.value)}
                                    className="model-select-inline"
                                >
                                    <option value="">Select model</option>
                                    {cellModelOptions.map(option => (
                                        <option key={option.id} value={option.id}>
                                            {formatCellModelLabel(option.id)}
                                        </option>
                                    ))}
                                </select>
                                {/* <div className="model-tooltip">
                                    {selectedModel 
                                        ? MODEL_OPTIONS.find(opt => opt.value === selectedModel)?.description
                                        : "Hover to see model description. Select a model to proceed with processing."}
                                </div> */}
                            </div>
                            <button
                                className="process-button"
                                onClick={handleProcess}
                                disabled={selectedRecords.length === 0 || !selectedCellModelId}
                            >
                                Process Selected ({selectedRecords.length})
                            </button>
                        </div>
                    </div>

                    <table className="data-table">
                        <thead>
                            <tr>
                                <th>
                                    <input
                                        type="checkbox"
                                        className={
                                            selectedRecords.length > 0 &&
                                                selectedRecords.length < filteredAndSortedRecords.length
                                                ? 'partial-checked'
                                                : ''
                                        }
                                        ref={checkbox => {
                                            if (checkbox) {
                                                checkbox.indeterminate =
                                                    selectedRecords.length > 0 &&
                                                    selectedRecords.length < filteredAndSortedRecords.length;
                                            }
                                        }}
                                        checked={selectedRecords.length === filteredAndSortedRecords.length}
                                        onChange={handleSelectAll}
                                    />
                                </th>
                                <th>Name</th>
                                <th onClick={toggleSortDirection}>
                                    Date {sortDirection === 'asc' ? '↑' : '↓'}
                                </th>
                                <th>Status</th>
                                <th>Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {filteredAndSortedRecords.map((record) => (
                                <tr key={record.id}>
                                    <td>
                                        <input
                                            type="checkbox"
                                            checked={selectedRecords.includes(record.id)}
                                            onChange={() => handleCheckboxChange(record.id)}
                                        />
                                    </td>
                                    <td>{record.name}</td>
                                    <td>{record.date}</td>
                                    <td>
                                        <span className={`status-badge ${record.status === 'Ready' ? 'status-imported' :
                                            record.status === 'Processing' ? 'status-processing' :
                                                record.status === 'Success' ? 'status-processed' :
                                                    record.status === 'Failed' ? 'status-failed' : ''
                                            }`}>
                                            {record.status}
                                        </span>
                                    </td>
                                    <td>
                                        <button
                                            className="icon-button"
                                            onClick={() => handleDeleteClick(record.id)}
                                            title="Delete file and associated data"
                                        >
                                            <DeleteIcon />
                                        </button>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>
            <Footer />
            <ConfirmationModal
                isOpen={isDeleteModalOpen}
                onClose={() => setIsDeleteModalOpen(false)}
                onConfirm={handleDelete}
                title="Confirm Deletion"
                message="Are you sure you want to delete this file and all associated data? This action cannot be undone."
            />
        </>
    );
}

export default TiffList; 