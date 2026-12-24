import type { HelpTopic } from "@/lib/help/topics";

/** Words in **bold** are the ones on the screen. */
export function Rich({ children }: { children: string }) {
  return (
    <>
      {children.split("**").map((part, i) =>
        i % 2 ? (
          <strong key={i} className="font-semibold text-foreground">
            {part}
          </strong>
        ) : (
          part
        ),
      )}
    </>
  );
}

/** One topic: what the screen is for, how to use it, what to know, and where Tally has it. */
export function HelpText({ topic }: { topic: HelpTopic }) {
  return (
    <div className="space-y-4 text-sm leading-relaxed text-muted-foreground">
      <p className="text-foreground">
        <Rich>{topic.about}</Rich>
      </p>
      {topic.steps && (
        <ol className="list-decimal space-y-2 pl-5 marker:font-medium marker:text-foreground">
          {topic.steps.map((s) => (
            <li key={s}>
              <Rich>{s}</Rich>
            </li>
          ))}
        </ol>
      )}
      {topic.notes && (
        <div>
          <p className="mb-1.5 font-semibold text-foreground">Good to know</p>
          <ul className="list-disc space-y-1.5 pl-5">
            {topic.notes.map((s) => (
              <li key={s}>
                <Rich>{s}</Rich>
              </li>
            ))}
          </ul>
        </div>
      )}
      {topic.tally && (
        <p>
          <span className="font-semibold text-foreground">In Tally: </span>
          {topic.tally}
        </p>
      )}
    </div>
  );
}
