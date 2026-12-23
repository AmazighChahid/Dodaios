"""A GPT-Live call that works through the chat.

The voice model of a call on the ChatGPT subscription hears and speaks; what
the person asks for is posted as their message in the assistant's conversation
and runs there like a typed one (same routing, model, tools, files, memory and
permission mode).

* ``words``: what the voice model is told, and what its delegations say.
* ``watch``: follows the chat turns that carry the requests of one call.
* ``record``: which requests of a call ran in the chat, for its transcript.
* ``resume``: what a new call is told of the work asked for before it.
* ``relay``: one call's requests on their way to the chat, and its replies back.

Wired up by ``dodaios_kael/patches/live_chat.py``.
"""
