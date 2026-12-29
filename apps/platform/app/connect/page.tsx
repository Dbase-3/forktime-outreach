import { AllowConnection } from "@/components/connect/allow";

export const metadata = { title: "Connect to Minti" };

/** Where Claude sends someone to let it into a workspace. Signed out: sign in first, then back here. */
export default function ConnectPage() {
  return <AllowConnection />;
}
