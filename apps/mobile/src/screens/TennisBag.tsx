import { useEffect, useState } from "react";
import { View } from "react-native";
import { Alert, Button, Card, Text } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import { readBag, writeBag, type Racket } from "../api/tennis-bag";
import { AuthInput } from "./AuthInput";
import { Choices } from "./ProfileForm";
import { sectionError } from "./profile-data";

const units = [["lb", "lb"], ["kg", "kg"]] as const;
const emptyRacket = { name: "", string: "", tension: "", unit: "lb" as "lb" | "kg" };

export function TennisBag({ accountId }: { accountId: string }) {
  const [rackets, setRackets] = useState<Racket[]>();
  const [attempt, setAttempt] = useState(0);
  const [editing, setEditing] = useState<number>();
  const [removing, setRemoving] = useState<number>();
  const [form, setForm] = useState(emptyRacket);
  const [errors, setErrors] = useState<{ name?: string; tension?: string }>({});
  const [error, setError] = useState<string>();
  const [success, setSuccess] = useState<string>();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    readBag(accountId).then(
      (items) => { if (active) setRackets(items); },
      () => { if (active) setError(sectionError); },
    );
    return () => { active = false; };
  }, [accountId, attempt]);

  function edit(index: number) {
    const racket = rackets?.[index];
    setForm(racket ? { ...racket, tension: racket.tension == null ? "" : String(racket.tension) } : emptyRacket);
    setEditing(index);
    setErrors({});
    setError(undefined);
    setSuccess(undefined);
  }

  async function persist(items: Racket[], message: string) {
    setSaving(true);
    setError(undefined);
    try {
      await writeBag(accountId, items);
      setRackets(items);
      setEditing(undefined);
      setRemoving(undefined);
      setSuccess(message);
    } catch {
      setError(removing === undefined ? "We couldn't save. Try again." : "We couldn't remove this racket. Try again.");
    } finally {
      setSaving(false);
    }
  }

  function save() {
    if (!rackets || editing === undefined || saving) return;
    const name = form.name.trim();
    const tension = form.tension.trim();
    const next = {
      name: name ? undefined : "Enter a racket name.",
      tension: tension && (!/^\d+(\.\d+)?$/.test(tension) || !Number.isFinite(+tension) || +tension <= 0) ? "Enter a valid tension." : undefined,
    };
    setErrors(next);
    if (next.name || next.tension) return;
    const items = [...rackets];
    items[editing] = { ...form, name, string: form.string.trim(), tension: tension ? +tension : null };
    void persist(items, "Racket saved.");
  }

  return (
    <Card>
      <View style={{ gap: spacing.md }}>
        <Text variant="heading">Virtual tennis bag</Text>
        {error && <Alert variant="error">{error}</Alert>}
        {success && <Alert variant="success">{success}</Alert>}
        {!rackets ? (
          error ? <Button variant="secondary" onPress={() => { setError(undefined); setAttempt((value) => value + 1); }}>Retry tennis bag</Button>
            : <Text>Loading…</Text>
        ) : editing !== undefined ? (
          <>
            <AuthInput label="Racket" required value={form.name} disabled={saving} error={errors.name}
              onChangeText={(name) => setForm({ ...form, name })} />
            <AuthInput label="String" value={form.string} disabled={saving} onChangeText={(string) => setForm({ ...form, string })} />
            <AuthInput label="Tension" type="decimal" value={form.tension} disabled={saving} error={errors.tension}
              onChangeText={(tension) => setForm({ ...form, tension })} />
            <Choices label="Unit" choices={units} value={form.unit} onChange={(unit) => setForm({ ...form, unit })} disabled={saving} />
            <Button loading={saving} onPress={save}>{saving ? "Saving" : "Save racket"}</Button>
            <Button variant="ghost" disabled={saving} onPress={() => { setEditing(undefined); setError(undefined); }}>Cancel racket edit</Button>
          </>
        ) : (
          <>
            {!rackets.length && <Text>No rackets yet. Add one to track your strings.</Text>}
            {rackets.map((racket, index) => (
              <View key={index} style={{ gap: spacing.xs }}>
                <Text variant="subheading">{racket.name}</Text>
                <Text>String: {racket.string || "Not set"}</Text>
                <Text>Tension: {racket.tension == null ? "Not set" : `${racket.tension} ${racket.unit}`}</Text>
                {removing === index ? (
                  <>
                    <Alert variant="info">Remove {racket.name}?</Alert>
                    <Button variant="secondary" loading={saving} onPress={() => {
                      void persist(rackets.filter((_, item) => item !== index), "Racket removed.");
                    }}>Confirm removal</Button>
                    <Button variant="ghost" disabled={saving} onPress={() => { setRemoving(undefined); setError(undefined); }}>Keep racket</Button>
                  </>
                ) : (
                  <>
                    <Button variant="secondary" disabled={removing !== undefined} onPress={() => edit(index)}>Edit {racket.name}</Button>
                    <Button variant="ghost" disabled={removing !== undefined} onPress={() => {
                      setRemoving(index); setError(undefined); setSuccess(undefined);
                    }}>Remove {racket.name}</Button>
                  </>
                )}
              </View>
            ))}
            <Button disabled={removing !== undefined} onPress={() => edit(rackets.length)}>Add racket</Button>
          </>
        )}
      </View>
    </Card>
  );
}
