import AuthenticationServices
import ExpoModulesCore

public class CourtsideGoogleAuthModule: Module {
  private var session: ASWebAuthenticationSession?
  private var waiting: Promise?
  private let presenter = Presenter()

  public func definition() -> ModuleDefinition {
    Name("CourtsideGoogleAuth")

    // Resolves nil when the person closes the sheet.
    AsyncFunction("authorize") { (url: URL, callbackScheme: String, promise: Promise) in
      let session = ASWebAuthenticationSession(url: url, callbackURLScheme: callbackScheme) { [weak self] callback, error in
        self?.session = nil
        self?.waiting = nil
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
      self.waiting = promise
      if !session.start() {
        self.session = nil
        self.waiting = nil
        promise.reject("ERR_GOOGLE_AUTH", "Google sign-in could not open")
      }
    }.runOnQueue(.main)

    // A cancelled session never calls back, so its promise is settled here.
    AsyncFunction("cancel") {
      self.session?.cancel()
      self.session = nil
      self.waiting?.resolve(nil)
      self.waiting = nil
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
