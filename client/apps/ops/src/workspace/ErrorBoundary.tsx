import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  /** root：应用顶层兜底（支持整窗重载）；pane：单标签/监控模式局部隔离 */
  mode?: "root" | "pane";
  /** 页面/模块名，用于提示用户是哪一页出错 */
  title?: string;
  /** 外部上下文变化（如切换机构）时自动清除错误态 */
  resetKey?: string | number;
  /** 标签页或监控模式传入关闭回调 */
  onClose?: () => void;
  children: ReactNode;
}

interface State {
  error: Error | null;
  componentStack?: string;
  copied: boolean;
}

function formatError(error: Error, componentStack?: string) {
  const parts = [`${error.name}: ${error.message}`];
  if (error.stack) parts.push(error.stack);
  if (componentStack) parts.push(`Component stack:${componentStack}`);
  return parts.join("\n\n");
}

/**
 * 分级错误边界：纯原生 DOM 实现，避免渲染兜底界面时依赖外部组件库再次抛错。
 * 单页异常被隔离在当前标签内，不影响其他保活标签与后台告警监听。
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, copied: false };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error, copied: false };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    this.setState({ componentStack: info.componentStack ?? undefined });
    console.error(`[ErrorBoundary:${this.props.title ?? this.props.mode ?? "pane"}]`, error, info.componentStack);
  }

  componentDidUpdate(prevProps: Props) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null, componentStack: undefined, copied: false });
    }
  }

  private retry = () => {
    this.setState({ error: null, componentStack: undefined, copied: false });
  };

  private copy = () => {
    const { error, componentStack } = this.state;
    if (!error) return;
    const text = formatError(error, componentStack);
    navigator.clipboard?.writeText(text).then(
      () => this.setState({ copied: true }),
      () => {},
    );
  };

  render() {
    const { error, componentStack, copied } = this.state;
    if (!error) return this.props.children;

    const { mode = "pane", title, onClose } = this.props;
    const isRoot = mode === "root";
    const heading = isRoot ? "客户端发生未预期异常" : `「${title || "当前页面"}」发生渲染异常`;
    const desc = isRoot
      ? "界面渲染中断，可以重新加载恢复；若反复出现请复制报错信息反馈给研发。"
      : "仅当前页面受影响，其他已打开的标签页与后台告警监听仍在正常运行。";

    return (
      <div className={`ops-eb${isRoot ? " ops-eb-root" : ""}`} role="alert">
        <div className="ops-eb-card">
          <div className="ops-eb-badge">!</div>
          <h2>{heading}</h2>
          <p className="ops-eb-desc">{desc}</p>
          <div className="ops-eb-msg mono">{error.message || String(error)}</div>
          <div className="ops-eb-actions">
            {isRoot ? (
              <button type="button" className="ops-eb-btn primary" onClick={() => window.location.reload()}>
                重新加载窗口
              </button>
            ) : (
              <button type="button" className="ops-eb-btn primary" onClick={this.retry}>
                重试本页
              </button>
            )}
            {onClose && (
              <button type="button" className="ops-eb-btn" onClick={onClose}>
                关闭此页
              </button>
            )}
            <button type="button" className="ops-eb-btn" onClick={this.copy}>
              {copied ? "已复制报错" : "复制报错信息"}
            </button>
          </div>
          {(error.stack || componentStack) && (
            <details className="ops-eb-details">
              <summary>查看技术详情</summary>
              <pre className="mono">{formatError(error, componentStack)}</pre>
            </details>
          )}
        </div>
      </div>
    );
  }
}
