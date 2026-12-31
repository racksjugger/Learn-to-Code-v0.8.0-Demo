# Changelog

## 0.9.1

**New**

- **Themes:** Dark, Light, High contrast, or the same as VS Code. Change it at the top right of Home, or with the command **Learn to Code!: Change Theme**. The preview's Console follows it.
- The extension has its own icon, and works in folders that VS Code doesn't trust yet (Restricted Mode).
- Skipped steps can be gone back to after a lesson is finished: from its last screen, and from its card on Home.

**Safer**

- JavaScript and TypeScript lessons that weren't built on your PC now ask before their first Run, like lessons in other languages. Before, such a program could read files outside its folder.
- Checking a lesson's code can't be tricked as easily into reading other files.
- Lesson files that were made to freeze or crash VS Code are refused.

**Fixed**

- **Your progress:** saves can't overtake each other any more, files that OneDrive or an antivirus holds for a moment are waited for, and lessons finished on another PC show as finished.
- **Typing:** the check no longer accepts code that means something else (`a--b` for `a - -b`, `.card.title` for `.card .title`). A double click or a held key no longer skips a card.
- **Building:** a failed retry keeps the best lesson so far, videos without sound or speech are handled, cancelling is quick, and progress shows at once.
- **Preview:** pictures, printing and links work in many more pages, and it no longer takes the keyboard while you type.
- **Run:** JavaScript and TypeScript programs that use `fs`, `readline`, `process.env` or decorators work.
- **Languages:** SQL from MySQL, PostgreSQL and SQL Server tutorials runs in many more cases, and correct TypeScript, Go, C and Bash code is no longer called wrong.
- **Windows accounts with letters such as é, я or 日 in their name:** Whisper, captions, C and Java work. Running Rust programs doesn't yet.
- **Looks:** language logos are centered, text is easier to read, narrow windows cut nothing off, and Windows' setting for less motion is followed.

## 0.9.0

- Lessons in almost any programming language, with a code check and **Run** for 18 of them.
- Languages that are missing can be downloaded with one click.
