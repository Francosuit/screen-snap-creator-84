import { supabase } from "@/integrations/supabase/client";

// Read once when the browser bundle loads, before the auth client consumes and clears the link's hash.
const hash = typeof window === "undefined" ? "" : window.location.hash;
let landed = hash.includes("type=recovery");
const failed = hash.includes("error_code=otp_expired") || hash.includes("error=access_denied");
if (typeof window !== "undefined") {
  supabase.auth.onAuthStateChange((event) => { if (event === "PASSWORD_RECOVERY") landed = true; });
}
/** True only when this tab was opened from a password-recovery email link. */
export const isRecoveryVisit = () => landed;
/** True when the recovery link was already used or has expired. */
export const recoveryLinkFailed = () => failed;
export const endRecoveryVisit = () => { landed = false; };
