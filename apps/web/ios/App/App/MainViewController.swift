import Capacitor
import UIKit

/// The app's web view controller: Capacitor's own, plus the plugins that live in this target.
class MainViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(AppleSignInPlugin())
    }
}
