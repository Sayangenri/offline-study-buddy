"""Stage 1: offline chat in the terminal, streaming through the RunAnywhere SDK."""

import study_buddy

study_buddy.start(lambda model, percent: print(f"\rDownloading {model}: {percent}%", end=""))
print("\nReady. Ask anything, or press Return on an empty line to quit.")

history = []
while question := input("\nYou: ").strip():
    print("Buddy: ", end="")
    answer = ""
    for event in study_buddy.ask(question, history):
        if event.is_token:
            answer += event.text
            print(event.text, end="", flush=True)
        elif event.is_completed:
            print(f"\n[{event.result.tokens_per_second:.0f} tokens/s on this machine]")
    history += [("user", question), ("assistant", answer)]
