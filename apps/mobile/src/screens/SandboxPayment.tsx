export type SandboxPaymentProps = {
  clientSecret: string;
  total: string;
  onComplete: () => Promise<void>;
};

export const SandboxPayment: (props: SandboxPaymentProps) => null = () => null;
