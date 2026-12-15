import { Eye, EyeOff } from "lucide-react";
import type { Mode } from "../shared/types";
export default function LoginScreen({
  loading,
  configured,
  mode,
  password,
  setPassword,
  showPassword,
  setShowPassword,
  rememberLogin,
  setRememberLogin,
  error,
  onSubmit,
}: {
  loading: boolean;
  configured: boolean;
  mode: Mode;
  password: string;
  setPassword: (value: string) => void;
  showPassword: boolean;
  setShowPassword: (value: boolean) => void;
  rememberLogin: boolean;
  setRememberLogin: (value: boolean) => void;
  error: string;
  onSubmit: () => void;
}) {
  if (loading)
    return (
      <div className="login">
        <div className="brand" aria-label="Jorik">
          j<span aria-hidden="true">●</span>rik
        </div>
        <p>Открываем ваши диалоги…</p>
      </div>
    );
  return (
    <div className="login">
      <div className="login-card">
        <div className="brand" aria-label="Jorik">
          j<span aria-hidden="true">●</span>rik
        </div>
        <h1>Вход в Jorik</h1>
        {mode === "demo" && (
          <div className="demo-label">Демонстрационный режим</div>
        )}
        {!configured ? (
          <p className="setup">
            Создайте владельца в терминале проекта:
            <br />
            <code>npm run owner</code>
            <br />
            Затем обновите страницу.
          </p>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              onSubmit();
            }}
          >
            <input
              type="hidden"
              name="username"
              autoComplete="username"
              value="owner"
            />
            <label htmlFor="owner-password">Пароль владельца</label>
            <div className="login-password">
              <input
                id="owner-password"
                name="password"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
              <button
                type="button"
                className="password-toggle"
                aria-label={showPassword ? "Скрыть пароль" : "Показать пароль"}
                aria-pressed={showPassword}
                onClick={() => setShowPassword(!showPassword)}
              >
                {showPassword ? <EyeOff size={19} /> : <Eye size={19} />}
              </button>
            </div>
            <label className="remember-login">
              <input
                type="checkbox"
                checked={rememberLogin}
                onChange={(e) => setRememberLogin(e.target.checked)}
              />
              Оставаться в системе на этом устройстве
            </label>
            <button className="primary">Войти</button>
          </form>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
