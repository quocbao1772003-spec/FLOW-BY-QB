import { Component, type ReactNode } from "react";
import { AsIcon } from "./AsIcon";

/** Chặn lỗi render trong tab Scale / màn job: 1 job lỗi dữ liệu không làm đen cả app. */
export class SafeBoundary extends Component<{ children: ReactNode; label?: string; onClose?(): void; resetKey?: string }, { err: Error | null }> {
  state = { err: null as Error | null };
  static getDerivedStateFromError(err: Error) { return { err }; }
  componentDidCatch(err: Error) { console.error("[ads-scale]", err); }
  componentDidUpdate(p: { resetKey?: string }) { if (p.resetKey !== this.props.resetKey && this.state.err) this.setState({ err: null }); }
  render() {
    if (!this.state.err) return this.props.children;
    return (
      <div className="as-root as-page">
        <div className="as-card2 as-safe">
          <AsIcon n="alert" size={20} />
          <div>
            <b>{this.props.label || "Màn này"} gặp lỗi hiển thị dữ liệu</b>
            <p className="as-sub" style={{ margin: "4px 0 0" }}>Dữ liệu job có trường lạ nên không vẽ được. Các tab khác vẫn dùng bình thường. Chi tiết: {String(this.state.err.message || this.state.err).slice(0, 200)}</p>
          </div>
          <span className="as-sp" />
          <button type="button" className="as-btn" onClick={() => this.setState({ err: null })}><AsIcon n="refresh" />Thử lại</button>
          {this.props.onClose && <button type="button" className="as-btn" onClick={this.props.onClose}><AsIcon n="x" />Đóng</button>}
        </div>
      </div>
    );
  }
}
