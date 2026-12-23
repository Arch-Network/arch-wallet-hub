import { ClosingCta } from "./components/ClosingCta";
import { CustodySection } from "./components/CustodySection";
import { DevelopersSection } from "./components/DevelopersSection";
import { Footer } from "./components/Footer";
import { Hero } from "./components/Hero";
import { Navbar } from "./components/Navbar";
import { PrimeStory } from "./components/PrimeStory";
import { SecuritySection } from "./components/SecuritySection";

export function App() {
  return (
    <div className="page-shell">
      <a href="#main-content" className="skip-link">
        Skip to content
      </a>
      <Navbar />
      <main id="main-content">
        <Hero />
        <PrimeStory />
        <CustodySection />
        <SecuritySection />
        <DevelopersSection />
        <ClosingCta />
      </main>
      <Footer />
    </div>
  );
}
