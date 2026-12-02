import { AuthPage, type AuthQuery } from "@/components/board/auth-page";

export const metadata = { robots: { index: false } };

export default function Page({ searchParams }: { searchParams: AuthQuery }) {
  return <AuthPage mode="signup" searchParams={searchParams} />;
}
