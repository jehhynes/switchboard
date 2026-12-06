// Going to a question card (PRD R103): the chip over the composer while open questions are out of view.

/** The chip over the composer while the newest card that can be answered is not in view: how many questions wait; a click goes to the oldest. */
export function QuestionsChip({ count, hidden, go }: { count: number; hidden: boolean; go(): void }) {
  return (
    <button class="question-waiting" type="button" title="Go to the questions" hidden={hidden} onClick={go}>
      {count === 0 ? null : (
        <>
          <span class="codicon codicon-question" aria-hidden="true"></span>
          {`${count} question${count === 1 ? '' : 's'} waiting`}
        </>
      )}
    </button>
  );
}
