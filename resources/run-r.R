# Runs a lesson's R program, or only reads it. Learn to Code starts it with Rscript:
#   Rscript --vanilla run-r.R main.R             runs it
#   Rscript --vanilla run-r.R --check a.R b.R    prints the mistakes that R's parser finds, as "a.R:3:5: why"
local({
  files <- commandArgs(TRUE)
  if (files[1] == "--check") {
    for (name in files[-1]) tryCatch(
      invisible(parse(name, encoding = "UTF-8")),
      error = function(e) cat(conditionMessage(e), "\n", sep = "")
    )
    return(invisible())
  }
  # readline() doesn't wait for an answer in a program that Rscript runs, so the lesson's program gets one that does. It's
  # attached, because many programs start by clearing their own variables.
  keyboard <- file("stdin", "r")
  ask <- function(prompt = "") {
    cat(prompt)
    answer <- readLines(keyboard, 1)
    if (length(answer)) answer else ""
  }
  attach(list(readline = ask), name = "learn-to-code", warn.conflicts = FALSE)
  started <- Sys.time()
  source(files[1], encoding = "UTF-8", print.eval = TRUE)
  graphics.off()
  if (isTRUE(file.mtime("Rplots.pdf") >= started)) cat("\nThe plots are in Rplots.pdf, in the lesson's folder.\n")
})
