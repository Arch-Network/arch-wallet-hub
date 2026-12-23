import { Capabilities } from "./components/Capabilities";
import { DevelopersSection } from "./components/DevelopersSection";
import { FinalCta } from "./components/FinalCta";
import { Footer } from "./components/Footer";
import { Hero } from "./components/Hero";
import { Navbar } from "./components/Navbar";
import { PrimeShowcase } from "./components/PrimeShowcase";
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
        <PrimeShowcase />
        <Capabilities />
        <SecuritySection />
        <DevelopersSection />
        <FinalCta />
      </main>
      <Footer />
    </div>
  );
}
