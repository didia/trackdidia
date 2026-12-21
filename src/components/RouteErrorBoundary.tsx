import { Component, type ErrorInfo, type ReactNode } from "react";
import { withTranslation, type WithTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { logDebug } from "../lib/debug";

interface Props extends WithTranslation {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * Keeps a crash inside one page from blanking the whole window: the sidebar stays usable and the
 * person gets a way out instead of an empty screen. The shell remounts it per path, so moving to
 * another page clears the error.
 */
class RouteErrorBoundaryView extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    logDebug("error", "app.routeError", error.message, { stack: info.componentStack });
  }

  render() {
    const { error } = this.state;
    const { t } = this.props;
    if (!error) {
      return this.props.children;
    }

    return (
      <div className="page" role="alert">
        <section className="panel">
          <h2>{t("crash.title")}</h2>
          <p className="muted-copy">{t("crash.body")}</p>
          <details>
            <summary>{t("crash.details")}</summary>
            <pre className="payload-preview">{error.message}</pre>
          </details>
          <div className="section-actions">
            <button
              className="button button--primary"
              type="button"
              onClick={() => this.setState({ error: null })}
            >
              {t("crash.retry")}
            </button>
            <Link className="button" to="/">
              {t("crash.home")}
            </Link>
          </div>
        </section>
      </div>
    );
  }
}

export const RouteErrorBoundary = withTranslation("common")(RouteErrorBoundaryView);
