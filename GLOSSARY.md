# TakeTwo

A local app that clones a voice and reads long scripts aloud in it. Formerly called VoiceForge.

## Language

**TakeTwo**:
This app: the voice-cloning narration studio, on Mac and Windows.
_Avoid_: VoiceForge (its former name)

**Narration language**:
The language a narration is spoken and checked in; defaults to the voice's language.

**Narration**:
One script read aloud in one voice, with its finished audio. It holds the lasting outcome of the work done on it.
_Avoid_: Generation, render, job

**Part**:
A short, sentence-aligned piece of a narration's script, recorded on its own and joined into the finished audio.
_Avoid_: Chunk, segment

**Take**:
One recording attempt of a part. A part may have several takes, and one is kept.
_Avoid_: Attempt, sample

**Re-speak**:
Recording one chosen part again, optionally with new text, while every other part stays as it is.
_Avoid_: Regenerate

**Stopped**:
The state of a narration whose work ended before finishing, whether you pressed Stop or the app closed. Its finished parts are kept and it can be resumed.
_Avoid_: Cancelled, interrupted

**Needs review**:
A part whose kept take failed a quality check, or a narration that has such parts. The narration is still complete and playable.
_Avoid_: Flagged

**Sounds fine**:
A person's decision, after listening, to keep a part that needs review as it is. The part stops needing review until it is spoken again.
_Avoid_: Approve, dismiss, accept

**Earlier take**:
A part's previous kept take, held after a re-speak so the two can be heard side by side and either one kept.
_Avoid_: Backup, version

**Accent**:
A label on a voice, such as British or Mexican, for sorting and finding it. It never changes the audio: the accent you hear comes from the recording.
_Avoid_: Dialect, style

**Model**:
The speech engine that speaks a narration (Qwen3-TTS, VoxCPM2...). Three are shown under plain names: Steady, Studio and Quick. These are names for the same models, not different audio.
_Avoid_: Engine (in the app), tier

**Direction**:
How a part should be spoken, from a direction tag in the script or the narration's direction line. A tag is a known word (`[whispers]`) or a short description (`[low, steady voice]`); tags side by side stack in order. Only models that follow direction use it; tags are never spoken, and sound effects or stage directions are left out.
_Avoid_: Delivery tag, emotion tag
