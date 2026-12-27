"use client";

import { Button, Input, Text } from "@courtside/ui/web";
import { useId, useRef, useState, type FormEvent, type Ref } from "react";
import { api, type ActivitySession } from "@/lib/api";
import { AuthError } from "@/lib/auth";
import { useFeedWrite } from "./feedState";
import { Feedback, localDate, Panel, StepTitle } from "./Phase2";

function optionalMetric(value: string) {
  return value === "" ? null : Number(value);
}

function validMetric(value: number | null) {
  return value === null || (Number.isSafeInteger(value) && value >= 0);
}

function localTime(date: string, time: string) {
  const [hour, minute] = time.split(":").map(Number);
  const parsed = new Date(`${date}T${time}`);
  return parsed.getHours() === hour && parsed.getMinutes() === minute ? parsed : null;
}

function TimeField({ inputRef, label, timezone, value, onChange, error, busy }: {
  inputRef: Ref<HTMLInputElement>; label: string; timezone: string; value: string;
  onChange: (value: string) => void; error?: string; busy: boolean;
}) {
  const id = useId();
  return <div className="cs-field">
    <label htmlFor={id}>{label}</label>
    <input ref={inputRef} id={id} type="time" required value={value} readOnly={busy}
      onChange={(event) => onChange(event.currentTarget.value)}
      aria-invalid={!!error || undefined} aria-describedby={error ? `${id}-zone ${id}-error` : `${id}-zone`} />
    <span id={`${id}-zone`}>Local time ({timezone})</span>
    {error && <span role="alert" id={`${id}-error`} className="cs-field-error">{error}</span>}
  </div>;
}

export function SessionLog({ onSaved, onClose }: { onSaved: (session: ActivitySession) => void; onClose: () => void }) {
  const [date, setDate] = useState(() => localDate(new Date()));
  const [start, setStart] = useState("09:00");
  const [end, setEnd] = useState("");
  const [endDate, setEndDate] = useState("");
  const [includeMetrics, setIncludeMetrics] = useState(false);
  const [distance, setDistance] = useState("");
  const [calories, setCalories] = useState("");
  const [validate, setValidate] = useState(false);
  const [failure, setFailure] = useState<"save" | "consent" | "withoutMetrics">();
  const { busy, run } = useFeedWrite();
  const dateField = useRef<HTMLInputElement>(null);
  const startField = useRef<HTMLInputElement>(null);
  const endDateField = useRef<HTMLInputElement>(null);
  const endField = useRef<HTMLInputElement>(null);
  const distanceField = useRef<HTMLInputElement>(null);
  const caloriesField = useRef<HTMLInputElement>(null);
  const startsAt = localTime(date, start);
  const endsAt = localTime(endDate || date, end);
  const endDateValid = !endDate || endDate >= date;
  const endLater = startsAt && endsAt && endsAt > startsAt;
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const consentMissing = failure === "consent";
  const canSaveWithoutMetrics = consentMissing || failure === "withoutMetrics";
  const distanceMeters = includeMetrics ? optionalMetric(distance) : null;
  const caloriesBurned = includeMetrics ? optionalMetric(calories) : null;
  const distanceValid = validMetric(distanceMeters);
  const caloriesValid = validMetric(caloriesBurned);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    save(false);
  }

  function save(withoutMetrics: boolean) {
    if (busy) return;
    setValidate(true);
    if (!canSaveWithoutMetrics) setFailure(undefined);
    if (!date) return dateField.current?.focus();
    if (!startsAt) return startField.current?.focus();
    if (!endDateValid) return endDateField.current?.focus();
    if (!endsAt || !endLater) return endField.current?.focus();
    if (!withoutMetrics && !distanceValid) return distanceField.current?.focus();
    if (!withoutMetrics && !caloriesValid) return caloriesField.current?.focus();
    const input = {
      startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString(),
      distanceMeters: withoutMetrics ? null : distanceMeters,
      caloriesBurned: withoutMetrics ? null : caloriesBurned,
    };
    const hasMetrics = input.distanceMeters !== null || input.caloriesBurned !== null;
    void run(input, (key) => api.createSession(input, key), onSaved, (error) => {
      setFailure(withoutMetrics ? "withoutMetrics" :
        hasMetrics && error instanceof AuthError && error.code === "CONSENT_REQUIRED" ? "consent" : "save");
    });
  }

  return <Panel>
    <StepTitle>Log a session</StepTitle>
    <form onSubmit={submit} noValidate>
      <fieldset className="cs-fieldset cs-stack" aria-disabled={busy || undefined}>
        <div className="cs-grid">
          <Input ref={dateField} label="Date" type="date" required value={date} onChangeText={(value) => { if (!busy) setDate(value); }}
            error={validate && !date ? "Enter a date." : undefined} />
          <TimeField inputRef={startField} label="Start time" value={start} onChange={setStart} busy={busy}
            timezone={timezone} error={validate && !!date && !startsAt ? "Enter a valid start time." : undefined} />
          <Input ref={endDateField} label="End date (optional)" type="date" value={endDate} onChangeText={(value) => { if (!busy) setEndDate(value); }}
            helperText="Leave blank if the session ended on the same day."
            error={validate && !endDateValid ? "End date must be on or after the start date." : undefined} />
          <TimeField inputRef={endField} label="End time" value={end} onChange={setEnd} busy={busy}
            timezone={timezone} error={validate && !!date && endDateValid
              ? !endsAt ? "Enter a valid end time." : startsAt && !endLater ? "End time must be after start time." : undefined
              : undefined} />
        </div>
        <label className="cs-row cs-check"><input type="checkbox" checked={includeMetrics} onChange={(event) => {
          if (busy) return;
          setIncludeMetrics(event.target.checked);
          if (!event.target.checked) {
            setDistance("");
            setCalories("");
            if (canSaveWithoutMetrics) setFailure(undefined);
          }
        }} />Include optional health metrics (distance and calories) — stored privately on your account only</label>
        {includeMetrics && <div className="cs-grid">
          <Input ref={distanceField} label="Distance (meters)" type="number" value={distance} onChangeText={(value) => { if (!busy) setDistance(value); }}
            error={validate && !distanceValid ? "Enter a whole number of meters, zero or more." : undefined} />
          <Input ref={caloriesField} label="Calories burned" type="number" value={calories} onChangeText={(value) => { if (!busy) setCalories(value); }}
            error={validate && !caloriesValid ? "Enter a whole number of calories, zero or more." : undefined} />
        </div>}
        <Text>Only you can see this session. Logging a session does not publish to the community feed or affect Courtside Elo.</Text>
        <Feedback loading={busy ? "Saving session" : undefined} error={consentMissing
          ? "Saving distance or calories requires activity health consent. You can still save this session without metrics."
          : failure ? "We couldn't save your session." : undefined} />
        <div className="cs-row cs-cta">
          <button className="cs-feed-submit" type="submit" aria-disabled={busy || undefined}>
            {failure === "save" ? "Try again" : "Save session"}
          </button>
          {canSaveWithoutMetrics && <Button variant="secondary" type="button" onPress={() => save(true)}>
            Save without metrics
          </Button>}
          <Button variant="secondary" onPress={() => { if (!busy) onClose(); }}>Cancel</Button>
        </div>
      </fieldset>
    </form>
  </Panel>;
}
