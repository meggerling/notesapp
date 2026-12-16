import AuthenticationServices
import Capacitor

/// Sign in with Apple for the web app, as a tiny in-app Capacitor plugin (JS name "AppleSignIn").
///
/// Written here rather than taken from npm: the community plugin's Swift package only accepts
/// Capacitor 7. It asks Apple for the person's name only (never their email: accounts are linked by
/// Apple's stable user ID), and passes the caller's nonce through so the server can check the token
/// was made for this sign-in.
@objc(AppleSignInPlugin)
public class AppleSignInPlugin: CAPPlugin, CAPBridgedPlugin, ASAuthorizationControllerDelegate,
    ASAuthorizationControllerPresentationContextProviding
{
    public let identifier = "AppleSignInPlugin"
    public let jsName = "AppleSignIn"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "authorize", returnType: CAPPluginReturnPromise)
    ]

    private var pending: CAPPluginCall?

    /// { nonce: string, requestName?: boolean } -> { identityToken, authorizationCode, user, givenName?, familyName? }
    @objc func authorize(_ call: CAPPluginCall) {
        guard let nonce = call.getString("nonce"), !nonce.isEmpty else {
            call.reject("A nonce is required.")
            return
        }
        let request = ASAuthorizationAppleIDProvider().createRequest()
        if call.getBool("requestName") ?? true {
            request.requestedScopes = [.fullName]
        }
        request.nonce = nonce

        DispatchQueue.main.async {
            self.pending?.reject("Another Sign in with Apple request started.", "SUPERSEDED")
            self.pending = call
            let controller = ASAuthorizationController(authorizationRequests: [request])
            controller.delegate = self
            controller.presentationContextProvider = self
            controller.performRequests()
        }
    }

    public func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        bridge?.viewController?.view.window ?? ASPresentationAnchor()
    }

    public func authorizationController(
        controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization
    ) {
        guard let call = pending else { return }
        pending = nil
        guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
            let tokenData = credential.identityToken,
            let identityToken = String(data: tokenData, encoding: .utf8)
        else {
            call.reject("Apple didn't return an identity token.", "NO_TOKEN")
            return
        }
        var result: [String: Any] = [
            "identityToken": identityToken,
            "user": credential.user,
        ]
        if let code = credential.authorizationCode, let codeString = String(data: code, encoding: .utf8) {
            result["authorizationCode"] = codeString
        }
        if let given = credential.fullName?.givenName { result["givenName"] = given }
        if let family = credential.fullName?.familyName { result["familyName"] = family }
        call.resolve(result)
    }

    public func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        guard let call = pending else { return }
        pending = nil
        switch (error as? ASAuthorizationError)?.code {
        case .canceled:
            call.reject("Sign in with Apple was canceled.", "CANCELED")
        case .unknown:
            // What iOS reports when no Apple Account is signed in on the device (and the person closed its prompt).
            call.reject(
                "Sign in with Apple isn't available. Check that you're signed in to your Apple Account in Settings.",
                "UNAVAILABLE", error)
        default:
            call.reject("Sign in with Apple didn't work. Please try again.", "FAILED", error)
        }
    }
}
