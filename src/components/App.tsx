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

  const handleLogout = useCallback(async (returnPath?: string) => {
    try {
      await fetch(`${process.env.REACT_APP_FAST_API_HOST}/ikem_api/logout`, {
        method: 'POST',
        credentials: 'include',
      });
    } catch {
      // ignore
    }
    AuthService.clearAccessToken();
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

  // On mount: try to restore session via refresh token (httpOnly cookie)
  useEffect(() => {
    const validateAuth = async () => {
      const storedLastActivity = localStorage.getItem('lastActivity');
      if (storedLastActivity) {
        const timeSinceLastActivity = Date.now() - parseInt(storedLastActivity, 10);
        if (timeSinceLastActivity >= TIMEOUT_DURATION) {
          handleLogout();
          setIsValidating(false);
          return;
        }
      }

      try {
        const hasSession = await AuthService.refreshToken();
        setIsAuthenticated(hasSession);
      } catch {
        setIsAuthenticated(false);
      } finally {
        setIsValidating(false);
      }
    };

    validateAuth();
  }, [handleLogout]);

  // Proactive refresh: refresh access token before it expires (every 1 min check)
  useEffect(() => {
    if (!isAuthenticated) return;
    const refreshInterval = setInterval(async () => {
      if (AuthService.isTokenExpiringSoon(2 * 60 * 1000)) {
        await AuthService.refreshToken();
      }
    }, 60000);
    return () => clearInterval(refreshInterval);
  }, [isAuthenticated]);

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
        const timeSinceLastActivity = currentTime - parseInt(storedLastActivity, 10);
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