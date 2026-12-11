import { useEffect } from 'react';
import { AuthProvider } from './auth/AuthProvider';
import { useAuth } from './auth/authContext';
import AuthedApp from './components/AuthedApp';
import LoadingScreen from './components/LoadingScreen';
import LoginPage from './components/LoginPage';

function Root() {
  const { status } = useAuth();

  // 已登入時網址上的 ?sso= 沒有意義（登入頁才會讀它）；清掉，免得登出後被登入頁當成這一次的錯誤訊息。
  useEffect(() => {
    if (status.kind === 'authenticated' && new URLSearchParams(window.location.search).has('sso')) {
      window.history.replaceState(window.history.state, '', '/');
    }
  }, [status.kind]);

  if (status.kind === 'loading') return <LoadingScreen />;
  if (status.kind === 'anonymous') return <LoginPage />;
  return <AuthedApp key={status.user.id} user={status.user} />;
}

export default function App() {
  return (
    <AuthProvider>
      <Root />
    </AuthProvider>
  );
}
