export type SandboxPaymentProps = {
  clientSecret: string;
  total: string;
  onComplete: () => Promise<void>;
  onInterrupted?: () => Promise<void>;
};

export const SandboxPayment: (props: SandboxPaymentProps) => null = () => null;
