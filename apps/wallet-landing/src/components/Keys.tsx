import { useRef } from "react";
import { KEY_OPTIONS } from "../data/content";
import { useScrollProgress } from "../motion/useScrollProgress";

export function Keys() {
  const ref = useRef<HTMLElement>(null);
  useScrollProgress(ref, { mode: "enter" });

  return (
    <section id="keys" ref={ref} className="section section-raised">
      <div className="container keys reveal">
        <h2>Three ways to hold your keys</h2>
        <dl className="key-list">
          {KEY_OPTIONS.map((option) => (
            <div key={option.title}>
              <dt>{option.title}</dt>
              <dd>{option.body}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
