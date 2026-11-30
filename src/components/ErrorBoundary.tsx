import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, Home, RefreshCw } from 'lucide-react';
import { Button } from './ui';

interface Props {
  children: ReactNode;
  onResetHome?: () => void;
}

interface State {
  error: Error | null;
}

/** 全局错误边界：防止单题渲染异常或未知错误导致整页白屏 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[QuizStudio ErrorBoundary]', error, info.componentStack);
  }

  reset = () => this.setState({ error: null });

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-full bg-bad-soft text-bad">
          <AlertTriangle size={28} />
        </div>
        <div className="text-lg font-semibold">页面渲染遇到了一点问题</div>
        <p className="max-w-md text-sm text-muted">
          你的本地题库和作答数据都安全保存在浏览器中，不会丢失。错误信息：{this.state.error.message || '未知错误'}
        </p>
        <div className="flex gap-2">
          {this.props.onResetHome && (
            <Button
              variant="primary"
              icon={<Home size={15} />}
              onClick={() => {
                this.reset();
                this.props.onResetHome?.();
              }}
            >
              返回首页
            </Button>
          )}
          <Button icon={<RefreshCw size={15} />} onClick={() => window.location.reload()}>
            刷新页面
          </Button>
        </div>
      </div>
    );
  }
}
