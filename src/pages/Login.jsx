import { useState } from 'preact/hooks';
import { api, setToken } from '../api.js';

export function Login() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { token } = await api.post('/api/login', { username, password });
      setToken(token);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="login">
      <form class="login-card" onSubmit={submit}>
        <img class="login-logo" src="/logo.png" alt="GoRent – car rental services" />
        <h1>Back office sign in</h1>
        <p class="muted">Fleet, rentals, maintenance and accounting.</p>
        <label class="field"><span class="field-label">Username</span>
          <input autoFocus required autocomplete="username" value={username} onInput={(e) => setUsername(e.currentTarget.value)} />
        </label>
        <label class="field"><span class="field-label">Password</span>
          <input type="password" required autocomplete="current-password" value={password} onInput={(e) => setPassword(e.currentTarget.value)} />
        </label>
        {error && <p class="error-text">{error}</p>}
        <button class="btn primary block" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </div>
  );
}
