import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import { useAuthStore, watchSession } from './store/authStore';
import Login from './pages/Login';
import AdminDashboard from './pages/admin/Dashboard';
import GestionnaireDashboard from './pages/gestionnaire/Dashboard';
import StockDashboard from './pages/stock/Dashboard';
import AppelantDashboard from './pages/appelant/Dashboard';
import LivreurDashboard from './pages/livreur/Dashboard';
import Layout from './components/Layout';
import WhatsAppInbox from './pages/common/WhatsAppInbox';

function App() {
  const { isAuthenticated, isLoading, restoreFailed, loadUser, logout, user } = useAuthStore();
  const queryClient = useQueryClient();
  const inbox = import.meta.env.VITE_WHATSAPP_WEB !== 'false' && (user?.role === 'APPELANT' || user?.role === 'ADMIN');
  const inboxOnly = inbox && import.meta.env.VITE_INBOX_ONLY === 'true';

  useEffect(() => watchSession(() => queryClient.clear()), [queryClient]);

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary-600"></div>
      </div>
    );
  }

  if (restoreFailed) {
    return (
      <main className="min-h-screen flex items-center justify-center p-4">
        <section className="max-w-md rounded-3xl bg-white border border-[#e0e8e6] p-7 shadow-sm">
          <h1 className="text-xl font-extrabold">Serveur momentanément indisponible</h1>
          <p role="status" className="my-4 text-sm text-gray-600">
            Votre session est conservée. Vérifiez votre connexion Internet et réessayez.
          </p>
          <div className="flex flex-wrap gap-3">
            <button className="btn btn-primary" onClick={() => void loadUser()}>Réessayer</button>
            <button className="btn btn-secondary" onClick={logout}>Déconnexion</button>
          </div>
        </section>
      </main>
    );
  }

  return (
    <BrowserRouter>
      <Toaster position="top-right" />
      <Routes>
        <Route path="/login" element={!isAuthenticated ? <Login /> : <Navigate to="/" />} />
        
        <Route
          path="/*"
          element={
            isAuthenticated ? (
              <Layout>
                <Routes>
                  {inbox && <Route path="/whatsapp" element={<WhatsAppInbox key={user.id} />} />}
                  {inboxOnly && <Route path="*" element={<Navigate to="/whatsapp" replace />} />}
                  <Route
                    path="/"
                    element={
                      inboxOnly ? <Navigate to="/whatsapp" replace /> :
                      user?.role === 'ADMIN' ? <Navigate to="/admin" /> :
                      user?.role === 'GESTIONNAIRE' ? <Navigate to="/gestionnaire" /> :
                      user?.role === 'GESTIONNAIRE_STOCK' ? <Navigate to="/stock" /> :
                      user?.role === 'APPELANT' ? <Navigate to="/appelant" /> :
                      user?.role === 'LIVREUR' ? <Navigate to="/livreur" /> :
                      <Navigate to="/login" />
                    }
                  />
                  {!inboxOnly && user?.role === 'ADMIN' && (
                    <Route path="/admin/*" element={<AdminDashboard />} />
                  )}
                  {user?.role === 'GESTIONNAIRE' && (
                    <Route path="/gestionnaire/*" element={<GestionnaireDashboard />} />
                  )}
                  {user?.role === 'GESTIONNAIRE_STOCK' && (
                    <Route path="/stock/*" element={<StockDashboard />} />
                  )}
                  {!inboxOnly && user?.role === 'APPELANT' && (
                    <Route path="/appelant/*" element={<AppelantDashboard />} />
                  )}
                  {user?.role === 'LIVREUR' && (
                    <Route path="/livreur/*" element={<LivreurDashboard />} />
                  )}
                  {!inboxOnly && <Route path="*" element={<Navigate to="/" />} />}
                </Routes>
              </Layout>
            ) : (
              <Navigate to="/login" />
            )
          }
        />
      </Routes>
    </BrowserRouter>
  );
}

export default App;

