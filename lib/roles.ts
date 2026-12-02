import { getAccount } from "@/lib/account";

export async function getRole() {
  const role = (await getAccount())?.profile.role;
  return role === "moderator" || role === "admin" ? role : null;
}
