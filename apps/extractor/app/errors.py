class Unreadable(Exception):
    """The file is encrypted, damaged or not something the extractor reads: the worker fails the version at once.
    The message says why, for the service's log only: it is never sent to the caller."""


class TimedOut(Exception):
    """The file hit the time limit per document: nothing is wrong with the file itself. The message is for the log."""


class TooLarge(Exception):
    """The file holds more text than the deployment allows."""
