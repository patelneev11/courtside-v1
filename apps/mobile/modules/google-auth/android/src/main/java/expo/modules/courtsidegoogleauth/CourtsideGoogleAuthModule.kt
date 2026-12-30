package expo.modules.courtsidegoogleauth

import androidx.credentials.CredentialManager
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.GetCredentialCancellationException
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class CourtsideGoogleAuthModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("CourtsideGoogleAuth")

    // Resolves null when the person closes the account sheet.
    AsyncFunction("getIdToken") Coroutine { serverClientId: String, nonce: String ->
      val activity = appContext.currentActivity ?: throw Exceptions.MissingActivity()
      val option = GetSignInWithGoogleOption.Builder(serverClientId).setNonce(nonce).build()
      val request = GetCredentialRequest.Builder().addCredentialOption(option).build()
      try {
        val credential = CredentialManager.create(activity).getCredential(activity, request).credential
        check(credential is CustomCredential && credential.type == GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL) {
          "Google returned no ID token"
        }
        return@Coroutine GoogleIdTokenCredential.createFrom(credential.data).idToken
      } catch (_: GetCredentialCancellationException) {
        return@Coroutine null
      }
    }
  }
}
