/** A recovery phrase as numbered words, in the order they must be written down. */
export default function RecoveryPhraseGrid({ phrase }: { phrase: string }) {
  return (
    <div role="group" aria-label="Recovery phrase" className="recovery-grid">
      {phrase.split(" ").map((word, idx) => (
        <div key={idx} className="recovery-word">
          <span className="recovery-word-index">{idx + 1}.</span>
          {word}
        </div>
      ))}
    </div>
  );
}
