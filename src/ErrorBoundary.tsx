import { Component, type ErrorInfo, type ReactNode } from "react";

type Props = {
  children: ReactNode;
  fallbackTitle?: string;
  inline?: boolean;
  onReset?: () => void;
};

type State = {
  hasError: boolean;
  message: string;
};

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: "" };

  static getDerivedStateFromError(error: unknown): State {
    return {
      hasError: true,
      message:
        error instanceof Error && error.message
          ? error.message
          : "Произошла непредвиденная ошибка интерфейса.",
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("UI ErrorBoundary caught:", error, info.componentStack);
  }

  private handleReload = () => {
    window.location.reload();
  };

  private handleRetry = () => {
    this.setState({ hasError: false, message: "" });
    this.props.onReset?.();
  };

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div
        role="alert"
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: "12px",
          padding: this.props.inline ? "32px 16px" : "48px 20px",
          minHeight: this.props.inline ? "200px" : "100dvh",
          textAlign: "center",
          color: "var(--ink, #1f2421)",
          background: "var(--bg, #f7f6f2)",
        }}
      >
        <strong style={{ fontSize: "16px" }}>
          {this.props.fallbackTitle || "Не удалось отобразить экран"}
        </strong>
        <p
          style={{
            margin: 0,
            maxWidth: "360px",
            fontSize: "14px",
            opacity: 0.75,
          }}
        >
          Возможно, вышло обновление приложения или прервалась связь.
        </p>
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          {this.props.inline && (
            <button
              type="button"
              onClick={this.handleRetry}
              style={{
                padding: "8px 14px",
                borderRadius: "8px",
                border: "1px solid currentColor",
                background: "transparent",
                cursor: "pointer",
              }}
            >
              Повторить
            </button>
          )}
          <button
            type="button"
            onClick={this.handleReload}
            style={{
              padding: "8px 14px",
              borderRadius: "8px",
              border: "none",
              background: "#1f2421",
              color: "#fff",
              cursor: "pointer",
            }}
          >
            Обновить страницу
          </button>
        </div>
      </div>
    );
  }
}
