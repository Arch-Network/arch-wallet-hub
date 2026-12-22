/** A recovery phrase as numbered words, in the order they must be written down. */
export default function RecoveryPhraseGrid({ phrase }: { phrase: string }) {
  return (
    <div
      role="group"
      aria-label="Recovery phrase"
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(3, 1fr)",
        gap: "6px",
        marginBottom: "10px",
      }}
    >
      {phrase.split(" ").map((word, idx) => (
        <div
          key={idx}
          style={{
            padding: "6px 8px",
            borderRadius: "6px",
            background: "rgba(255, 255, 255, 0.06)",
            fontSize: "12px",
            fontFamily: "monospace",
          }}
        >
          <span style={{ opacity: 0.5, marginRight: "4px" }}>{idx + 1}.</span>
          {word}
        </div>
      ))}
    </div>
  );
}
