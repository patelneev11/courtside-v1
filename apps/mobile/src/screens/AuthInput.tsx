import { useTheme } from "@courtside/ui/native";
import { Input, type InputProps } from "../ui/compat/native";

export function AuthInput(props: InputProps) {
  return <Input {...props} theme={useTheme()} />;
}
