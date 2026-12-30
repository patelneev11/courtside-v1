import { useRef, useState } from "react";
import { View, type TextInput } from "react-native";
import { Alert, Button, Card, Text } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import { ApiError, signUp, type Account, type SignUpRole } from "../api/auth";
import { AuthInput } from "./AuthInput";
import { RouteHeading } from "./RouteHeading";
import { activeTermsVersion, TermsAcceptance } from "./TermsAcceptance";
import { ageIneligibleMessage, ageDenial, birthDateError, birthDateHelp, emailError, passwordError, passwordHelp, useAuthForm } from "./auth-form";

function formatBirthDate({ month, day, year }: { month: string; day: string; year: string }) {
  if (!month || !day || !year) return "";
  if (!/^\d{1,2}$/.test(month) || !/^\d{1,2}$/.test(day) || !/^\d{4}$/.test(year)) return "-";
  return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}

export function SignupAgeNotice({ onSignIn }: { onSignIn: () => void }) {
  return (
    <View style={{ gap: spacing.lg }}>
      <RouteHeading>Sign-up unavailable</RouteHeading>
      <Alert variant="error">{ageIneligibleMessage}</Alert>
      <Button variant="ghost" onPress={onSignIn}>Go to Sign in</Button>
    </View>
  );
}

export function SignUpScreen({ role, onRoleChange, onCreated, onAgeBlocked, onSwitch }: {
  role: SignUpRole;
  onRoleChange: (role: SignUpRole) => void;
  onCreated: (account: Account, role: SignUpRole) => void;
  onAgeBlocked: () => void;
  onSwitch: () => void;
}) {
  const termsVersion = activeTermsVersion();
  const [accepted, setAccepted] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [birthDate, setBirthDate] = useState({ month: "", day: "", year: "" });
  const nameInput = useRef<TextInput>(null);
  const emailInput = useRef<TextInput>(null);
  const passwordInput = useRef<TextInput>(null);
  const monthInput = useRef<TextInput>(null);
  const dayInput = useRef<TextInput>(null);
  const yearInput = useRef<TextInput>(null);
  const birthDateErrorPart = !birthDate.month ? "month" : !birthDate.day ? "day" : !birthDate.year ? "year" : "month";
  const { loading, error, errorCode, clearError, fields, editField, submit } = useAuthForm((field) => {
    const birthDateInput = { month: monthInput, day: dayInput, year: yearInput }[birthDateErrorPart];
    const target = { name: nameInput, email: emailInput, password: passwordInput, dateOfBirth: birthDateInput }[field];
    target.current?.focus();
  });

  function changeRole(value: SignUpRole) {
    onRoleChange(value);
    if (errorCode === "ROLE_INELIGIBLE" && value === "player") clearError();
  }

  function editBirthDate(part: keyof typeof birthDate, value: string) {
    const next = { ...birthDate, [part]: value };
    setBirthDate(next);
    editField("dateOfBirth", birthDateError(formatBirthDate(next)));
  }

  // A denied birth date takes the rest of the form with it.
  function discardForm() {
    setName("");
    setEmail("");
    setPassword("");
    setBirthDate({ month: "", day: "", year: "" });
    setAccepted(false);
  }

  function createAccount() {
    // Also reached from the keyboard, where the disabled button can't stop it.
    if (!termsVersion || !accepted) return;
    const dateOfBirth = formatBirthDate(birthDate);
    void submit(
      {
        name: undefined, email: emailError(email, "signup"), password: passwordError(password, "signup"),
        dateOfBirth: birthDateError(dateOfBirth),
      },
      async () => {
        const denial = ageDenial(dateOfBirth, role);
        if (denial) {
          discardForm();
          if (denial === "ROLE_INELIGIBLE") throw new ApiError(403, denial, "Coaches must be 18 or older.");
          onAgeBlocked();
          return;
        }
        let account: Account;
        try {
          account = await signUp({ ...(name.trim() ? { name: name.trim() } : {}), email: email.trim(), password, role, dateOfBirth });
        } catch (cause) {
          if (cause instanceof ApiError && ["AGE_INELIGIBLE", "ROLE_INELIGIBLE"].includes(cause.code)) discardForm();
          if (!(cause instanceof ApiError && cause.code === "AGE_INELIGIBLE")) throw cause;
          onAgeBlocked();
          return;
        }
        onCreated(account, role);
      },
    );
  }

  return (
    <View style={{ gap: spacing.lg }}>
      <RouteHeading>Create your account</RouteHeading>
      {error && <Alert variant="error">{error}</Alert>}
      <View style={{ gap: spacing.xs }}>
        <Text>Signing up as a {role}.</Text>
        <Button variant="secondary" disabled={loading} onPress={() => changeRole(role === "player" ? "coach" : "player")}>
          {role === "player" ? "Switch to coach" : errorCode === "ROLE_INELIGIBLE" ? "Sign up as a player" : "Switch to player"}
        </Button>
      </View>
      <Card>
        <View style={{ gap: spacing.md }}>
          <AuthInput
            ref={nameInput} label="Name (optional)" placeholder="Your name" disabled={loading}
            autoComplete="name" returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => emailInput.current?.focus()}
            value={name} error={fields.name} onChangeText={(value) => { setName(value); editField("name"); }}
          />
          <AuthInput
            ref={emailInput} label="Email" placeholder="you@example.com" type="email" required disabled={loading}
            autoComplete="email" returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => passwordInput.current?.focus()}
            value={email} error={fields.email} onChangeText={(value) => { setEmail(value); editField("email", emailError(value, "signup")); }}
          />
          <AuthInput
            ref={passwordInput} label="Password" placeholder="Enter a password" type="password" required disabled={loading}
            autoComplete="new-password" returnKeyType="next" submitBehavior="submit"
            onSubmitEditing={() => monthInput.current?.focus()} helperText={passwordHelp}
            value={password} error={fields.password} onChangeText={(value) => { setPassword(value); editField("password", passwordError(value, "signup")); }}
          />
          <View style={{ gap: spacing.sm }}>
            <Text variant="label">Date of birth</Text>
            <Text variant="caption">{birthDateHelp}</Text>
            <AuthInput
              ref={monthInput} label="Month" placeholder="MM" type="number" required disabled={loading}
              autoComplete="birthdate-month" returnKeyType="next" submitBehavior="submit"
              onSubmitEditing={() => dayInput.current?.focus()} value={birthDate.month}
              error={birthDateErrorPart === "month" ? fields.dateOfBirth : undefined}
              onChangeText={(value) => editBirthDate("month", value)}
            />
            <AuthInput
              ref={dayInput} label="Day" placeholder="DD" type="number" required disabled={loading}
              autoComplete="birthdate-day" returnKeyType="next" submitBehavior="submit"
              onSubmitEditing={() => yearInput.current?.focus()} value={birthDate.day}
              error={birthDateErrorPart === "day" ? fields.dateOfBirth : undefined}
              onChangeText={(value) => editBirthDate("day", value)}
            />
            <AuthInput
              ref={yearInput} label="Year" placeholder="YYYY" type="number" required disabled={loading}
              autoComplete="birthdate-year" returnKeyType="done" submitBehavior="submit"
              onSubmitEditing={createAccount} value={birthDate.year}
              error={birthDateErrorPart === "year" ? fields.dateOfBirth : undefined}
              onChangeText={(value) => editBirthDate("year", value)}
            />
          </View>
          {termsVersion ? <TermsAcceptance version={termsVersion} accepted={accepted} onChange={setAccepted} />
            : <Alert variant="error">Sign-up is unavailable until the Terms of Service are published.</Alert>}
          <Button disabled={!termsVersion || !accepted} size="lg" loading={loading} onPress={createAccount}>
            {loading ? "Creating account" : "Create account"}
          </Button>
        </View>
      </Card>
      <Button variant="ghost" disabled={loading} onPress={onSwitch}>Already have an account? Sign in</Button>
    </View>
  );
}
