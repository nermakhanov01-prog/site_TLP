import { AdminPanel } from "@/components/AdminPanel";
import { isAdminAuthenticated } from "@/lib/admin-auth";

export default async function AdminPage() {
  const authed = await isAdminAuthenticated();
  return <AdminPanel initiallyAuthed={authed} />;
}
