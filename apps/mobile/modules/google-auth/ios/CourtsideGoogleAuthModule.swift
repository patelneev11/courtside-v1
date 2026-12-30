import AuthenticationServices
import ExpoModulesCore

public class CourtsideGoogleAuthModule: Module {
  private var session: ASWebAuthenticationSession?
  private let presenter = Presenter()

  public func definition() -> ModuleDefinition {
    Name("CourtsideGoogleAuth")

    // Resolves nil when the person closes the sheet.
    AsyncFunction("authorize") { (url: URL, callbackScheme: String, promise: Promise) in
      let session = ASWebAuthenticationSession(url: url, callbackURLScheme: callbackScheme) { [weak self] callback, error in
        self?.session = nil
        if let callback {
          promise.resolve(callback.absoluteString)
        } else if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin {
          promise.resolve(nil)
        } else {
          promise.reject("ERR_GOOGLE_AUTH", "Google sign-in could not open")
        }
      }
      session.presentationContextProvider = self.presenter
      self.session = session
      if !session.start() {
        self.session = nil
        promise.reject("ERR_GOOGLE_AUTH", "Google sign-in could not open")
      }
    }.runOnQueue(.main)
  }
}

private class Presenter: NSObject, ASWebAuthenticationPresentationContextProviding {
  func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
    UIApplication.shared.connectedScenes
      .compactMap { ($0 as? UIWindowScene)?.keyWindow }
      .first ?? ASPresentationAnchor()
  }
}
