import { View } from "react-native";
import { Alert, Button, Text } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import { RouteHeading } from "./RouteHeading";

export function WelcomeScreen({ focusOnWeb, loading, sessionCheckFailed, onRetry, onSignUp, onSignIn }: {
  focusOnWeb: boolean;
  loading: boolean;
  sessionCheckFailed: boolean;
  onRetry: () => void;
  onSignUp: () => void;
  onSignIn: () => void;
}) {
  return (
    <View style={{ gap: spacing.lg }}>
      <RouteHeading focusOnWeb={focusOnWeb}>Courtside</RouteHeading>
      <Text>Book courts, lessons and classes near you.</Text>
      <View accessibilityLiveRegion="polite">
        {loading && <Text>Loading…</Text>}
      </View>
      {!loading && (
        <View style={{ gap: spacing.sm }}>
          {sessionCheckFailed && (
            <>
              <Alert variant="error">We couldn't check your session. Try again.</Alert>
              <Button variant="ghost" onPress={onRetry}>Try again</Button>
            </>
          )}
          <Button size="lg" onPress={onSignUp}>Create account</Button>
          <Button variant="secondary" onPress={onSignIn}>Sign in</Button>
        </View>
      )}
    </View>
  );
}
