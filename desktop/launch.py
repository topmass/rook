"""Run a sibling script as __main__ through Python's bytecode cache. Pass its absolute path first."""

import os
import sys

if __name__ == "__main__":
    # Installed services embed this file with -c so a rollback can still start an older checkout.
    if sys.argv[0] == "-c" and not getattr(sys.flags, "safe_path", False):
        sys.path[0] = os.path.dirname(os.path.realpath(sys.argv[1]))
    from importlib.machinery import SourceFileLoader

    sys.argv.pop(0)
    __file__ = sys.argv[0]
    __loader__ = SourceFileLoader(__name__, __file__)
    exec(__loader__.get_code(__name__))
