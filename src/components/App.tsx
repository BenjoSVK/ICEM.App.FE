import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { useState, useEffect, useCallback, useMemo } from 'react';
import './App.css';
import Navbar from './layout/Navbar';
import Home from '../pages/Home';
import ImageUpload from '../pages/ImageUpload';
import TiffList from '../pages/TiffList';
import GeoJSONList from '../pages/GeoJSONList';
import Login from './auth/Login';
import { AuthService } from '../application/Application/AuthService';
import { DataHandlerService } from '../application/Application/DataHandlerService';

interface ProtectedRouteProps {
  children: React.ReactNode;
  isAuthenticated: boolean;
}

interface PublicOnlyRouteProps {
  children: React.ReactNode;
  isAuthenticated: boolean;
}

const TIMEOUT_DURATION = 30 * 60 * 1000; // 30 minutes in milliseconds of inactivity

const ProtectedRoute = ({ children, isAuthenticated }: ProtectedRouteProps) => {
  if (!isAuthenticated) {
    return <Navigate to="/login" />;
  }
  return <>{children}</>;
};

const PublicOnlyRoute = ({ children, isAuthenticated }: PublicOnlyRouteProps) => {
  if (isAuthenticated) {
    return <Navigate to="/" replace />;
  }
  return <>{children}</>;
};

const App = () => {
  const dataHandlerService = useMemo(() => new DataHandlerService(), []);
  const [isAuthenticated, setIsAuthenticated] = useState(() => {
    // Initialize state from localStorage during first render
    // Start with false - will be validated on mount
    return false;
  });

  const [isValidating, setIsValidating] = useState(true);

  const [lastActivity, setLastActivity] = useState(() => {
    // Initialize lastActivity from localStorage or current time
    const storedLastActivity = localStorage.getItem('lastActivity');
    return storedLastActivity ? parseInt(storedLastActivity) : Date.now();
  });

  const handleLogout = useCallback((returnPath?: string) => {
    localStorage.removeItem('access_token');
    localStorage.removeItem('isAuthenticated');
    localStorage.removeItem('lastActivity');
    dataHandlerService.clearCellModelsCache();
    if (returnPath) {
      sessionStorage.setItem('loginRedirect', returnPath);
      window.location.href = '/login';
    } else {
      setIsAuthenticated(false);
    }
  }, [dataHandlerService]);

  useEffect(() => {
    if (!isAuthenticated) return;
    dataHandlerService.getPredictStructureCellModels('iedl').catch(error => {
      console.error('Failed to prefetch cell models:', error);
    });
  }, [isAuthenticated, dataHandlerService]);

  // Validate token on mount if it exists in localStorage
  useEffect(() => {
    const validateAuth = async () => {
      const storedAuth = localStorage.getItem('isAuthenticated');
      const storedToken = localStorage.getItem('access_token');
      const storedLastActivity = localStorage.getItem('lastActivity');
      
      // If no token or auth flag, user is not authenticated
      if (!storedToken || storedAuth !== 'true') {
        setIsValidating(false);
        setIsAuthenticated(false);
        return;
      }

      // Check timeout first
      if (storedLastActivity) {
        const timeSinceLastActivity = Date.now() - parseInt(storedLastActivity);
        if (timeSinceLastActivity >= TIMEOUT_DURATION) {
          handleLogout();
          setIsValidating(false);
          return;
        }
      }

      // Validate token with backend
      try {
        const isValid = await AuthService.validateToken();
        if (isValid) {
          setIsAuthenticated(true);
        } else {
          // Token is invalid, logout
          handleLogout();
        }
      } catch (error) {
        // Network error or invalid token
        handleLogout();
      } finally {
        setIsValidating(false);
      }
    };

    validateAuth();
  }, [handleLogout]);

  useEffect(() => {
    // Set up activity listeners
    const updateActivity = () => {
      const currentTime = Date.now();
      setLastActivity(currentTime);
      localStorage.setItem('lastActivity', currentTime.toString());
    };

    // Track user activity
    const events = ['mousedown', 'keydown', 'scroll', 'touchstart'];
    events.forEach(event => {
      document.addEventListener(event, updateActivity);
    });

    // Check for inactivity
    const inactivityCheck = setInterval(() => {
      const currentTime = Date.now();
      const storedLastActivity = localStorage.getItem('lastActivity');
      
      if (storedLastActivity && isAuthenticated) {
        const timeSinceLastActivity = currentTime - parseInt(storedLastActivity);
        if (timeSinceLastActivity >= TIMEOUT_DURATION) {
          const returnPath = window.location.pathname + window.location.search;
          handleLogout(returnPath);
        }
      }
    }, 60000); // Check every minute

    return () => {
      events.forEach(event => {
        document.removeEventListener(event, updateActivity);
      });
      clearInterval(inactivityCheck);
    };
  }, [isAuthenticated, handleLogout]);

  // Update localStorage when authentication state changes
  useEffect(() => {
    if (isAuthenticated) {
      localStorage.setItem('isAuthenticated', 'true');
    }
  }, [isAuthenticated]);

  // Show loading state while validating token
  if (isValidating) {
    return (
      <div className="App">
        <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100vh' }}>
          <p>Loading...</p>
        </div>
      </div>
    );
  }

  return (
    <Router>
      <div className="App">
        {isAuthenticated && <Navbar />}
        <Routes>
          <Route
            path="/login"
            element={
              <PublicOnlyRoute isAuthenticated={isAuthenticated}>
                <Login onLogin={setIsAuthenticated} />
              </PublicOnlyRoute>
            }
          />
          <Route
            path="/register"
            element={
              <PublicOnlyRoute isAuthenticated={isAuthenticated}>
                <Navigate to="/login" replace />
              </PublicOnlyRoute>
            }
          />
          <Route
            path="/"
            element={
              <ProtectedRoute isAuthenticated={isAuthenticated}>
                <Home />
              </ProtectedRoute>
            }
          />
          <Route
            path="/image-upload"
            element={
              <ProtectedRoute isAuthenticated={isAuthenticated}>
                <ImageUpload />
              </ProtectedRoute>
            }
          />
          <Route
            path="/tiff-list"
            element={
              <ProtectedRoute isAuthenticated={isAuthenticated}>
                <TiffList />
              </ProtectedRoute>
            }
          />
          <Route
            path="/geojson-list"
            element={
              <ProtectedRoute isAuthenticated={isAuthenticated}>
                <GeoJSONList />
              </ProtectedRoute>
            }
          />
        </Routes>
      </div>
    </Router>
  );
};

export default App;