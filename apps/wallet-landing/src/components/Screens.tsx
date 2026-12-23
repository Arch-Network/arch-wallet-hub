import { useCallback, useEffect, useRef, useState } from "react";
import { SCREENS } from "../data/content";
import { useScrollProgress } from "../motion/useScrollProgress";

// Matches the media query in global.css that pins this section.
const PINNED = "(min-width: 901px) and (min-height: 560px) and (prefers-reduced-motion: no-preference)";

export function Screens() {
  const ref = useRef<HTMLElement>(null);
  const jumpingUntil = useRef(0);
  const [active, setActive] = useState(0);

  const followScroll = useCallback((progress: number) => {
    if (!window.matchMedia(PINNED).matches || performance.now() < jumpingUntil.current) return;
    setActive(Math.min(Math.floor(progress * SCREENS.length), SCREENS.length - 1));
  }, []);
  useScrollProgress(ref, { mode: "sticky", onProgress: followScroll });
  useScrollProgress(ref, { mode: "through", cssVar: "--through" });

  useEffect(() => {
    const stopJump = () => {
      jumpingUntil.current = 0;
    };
    window.addEventListener("wheel", stopJump, { passive: true });
    window.addEventListener("touchstart", stopJump, { passive: true });
    return () => {
      window.removeEventListener("wheel", stopJump);
      window.removeEventListener("touchstart", stopJump);
    };
  }, []);

  function select(index: number) {
    setActive(index);
    const section = ref.current;
    if (!section || !window.matchMedia(PINNED).matches) return;

    jumpingUntil.current = performance.now() + 900;
    const top = section.getBoundingClientRect().top + window.scrollY;
    const travel = section.offsetHeight - window.innerHeight;
    window.scrollTo({ top: top + (travel * (index + 0.5)) / SCREENS.length, behavior: "smooth" });
  }

  return (
    <section id="wallet" ref={ref} className="screens-section">
      <div className="screens-stage">
        <div className="container screens">
          <div className="screens-copy">
            <h2>What you can do without opening a tab</h2>
            <div className="screen-list">
              {SCREENS.map((screen, index) => {
                const open = index === active;
                return (
                  <div key={screen.id} className={open ? "screen-item is-open" : "screen-item"}>
                    <h3>
                      <button
                        type="button"
                        aria-expanded={open}
                        aria-controls={`screen-${screen.id}`}
                        onClick={() => select(index)}
                      >
                        {screen.title}
                      </button>
                    </h3>
                    <div id={`screen-${screen.id}`} className="screen-body" aria-hidden={!open}>
                      <p>{screen.body}</p>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
          <div className="screen-stack">
            {SCREENS.map((screen, index) => (
              <img
                key={screen.id}
                src={screen.image}
                alt={screen.alt}
                width={400}
                height={640}
                className={index === active ? "screen is-active" : "screen"}
                aria-hidden={index !== active}
              />
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
