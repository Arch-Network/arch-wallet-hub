import { Developers } from "./components/Developers";
import { Footer } from "./components/Footer";
import { Hero } from "./components/Hero";
import { Install } from "./components/Install";
import { Keys } from "./components/Keys";
import { Navbar } from "./components/Navbar";
import { Screens } from "./components/Screens";
import { Signing } from "./components/Signing";

export function App() {
  return (
    <>
      <a href="#main-content" className="skip-link">
        Skip to content
      </a>
      <Navbar />
      <main id="main-content">
        <Hero />
        <Screens />
        <Keys />
        <Signing />
        <Developers />
        <Install />
      </main>
      <Footer />
    </>
  );
}
