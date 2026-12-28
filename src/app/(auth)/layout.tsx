import { ContentSlot } from "@/components/shell/content-slot";
import { SignInFilm } from "@/components/auth/film/film";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="fm-page">
      <SignInFilm />
      <main className="fm-main">
        <div className="fm-card dark" data-sign-in>
          <ContentSlot>{children}</ContentSlot>
        </div>
        <p className="fm-rights">© {new Date().getFullYear()} BIZACC</p>
      </main>
    </div>
  );
}
