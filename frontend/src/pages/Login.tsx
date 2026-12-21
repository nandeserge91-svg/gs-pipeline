import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { LogIn } from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuthStore } from '@/store/authStore';

export default function Login() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const login = useAuthStore((state) => state.login);
  const navigate = useNavigate();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);

    try {
      await login(email, password);
      toast.success('Connexion réussie !');
      navigate('/');
    } catch (error: any) {
      toast.error(error.response?.data?.error || 'Erreur de connexion');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <div className="max-w-md w-full rounded-3xl bg-white border border-[#e0e8e6] overflow-hidden shadow-sm">
        <div className="relative overflow-hidden bg-primary-700 text-white px-6 py-7 sm:px-9 sm:py-9">
          <div aria-hidden="true" className="absolute -right-20 -top-20 h-52 w-52 rounded-full border-[28px] border-[#ccf665]"></div>
          <div aria-hidden="true" className="absolute right-6 -bottom-7 h-16 w-16 rounded-full bg-[#d9d1ff]"></div>
          <h1 className="flex items-center gap-3 text-2xl font-extrabold tracking-tight">
            <img src="/af-mark.svg" width="38" height="38" alt="" />AFGestion
          </h1>
          <p className="mt-5 text-sm font-medium text-primary-50">Gestion des commandes et livraisons</p>
        </div>

        <div className="p-6 sm:p-9">
          <h2 className="text-xl font-extrabold mb-6">Connexion</h2>
          <form onSubmit={handleSubmit} className="space-y-6">
            <div>
              <label htmlFor="email" className="block text-sm font-medium text-gray-700 mb-2">
                Email
              </label>
              <input
                id="email"
                autoComplete="username"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="input"
                placeholder="votre@email.com"
                required
                autoFocus
              />
            </div>

            <div>
              <label htmlFor="password" className="block text-sm font-medium text-gray-700 mb-2">
                Mot de passe
              </label>
              <input
                id="password"
                autoComplete="current-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="input"
                placeholder="••••••••"
                required
              />
            </div>

            <button
              type="submit"
              disabled={isLoading}
              className="btn btn-primary w-full flex items-center justify-center gap-2"
            >
              {isLoading ? (
                <>
                  <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-white"></div>
                  <span>Connexion...</span>
                </>
              ) : (
                <>
                  <LogIn size={20} />
                  <span>Se connecter</span>
                </>
              )}
            </button>
          </form>
          <p className="mt-5 text-xs leading-5 text-gray-600">
            La session reste ouverte dans ce navigateur jusqu’à minuit, heure d’Abidjan.
            Sur un poste partagé, pensez à vous déconnecter.
          </p>
        </div>
      </div>
    </div>
  );
}










