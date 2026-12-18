import Capacitor
import UIKit

/// The app's web view controller: Capacitor's own, plus the plugins that live in this target.
class MainViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(AppleSignInPlugin())
        bridge?.registerPluginInstance(QuickCapturePlugin())
        // The page draws its own colour under the status bar and its own bars (docs/ux-plan.md Phase 5).
        // iOS 26's soft edge over scrolled content takes its tint from the web view's light background,
        // which shows as a grey band in dark mode, so it's off.
        if #available(iOS 26.0, *) {
            webView?.scrollView.topEdgeEffect.isHidden = true
            webView?.scrollView.bottomEdgeEffect.isHidden = true
        }
    }
}
