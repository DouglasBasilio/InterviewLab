"""Regressões do filtro de silêncio, sem carregar modelo nem acessar a rede."""
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parent))
from transcriber import transcript_text, transcription_options


class TranscriptTests(unittest.TestCase):
    def test_noise_and_speech(self):
        self.assertEqual(transcript_text([SimpleNamespace(text="Thank you for watching.")]), "")
        self.assertEqual(transcript_text([SimpleNamespace(text="What is SOLID?")]), "What is SOLID?")

    def test_repetition_and_low_confidence(self):
        self.assertEqual(transcript_text([SimpleNamespace(text="repeated noise", compression_ratio=3, avg_logprob=-1)]), "")
        self.assertEqual(transcript_text([SimpleNamespace(text="noise", no_speech_prob=.9, avg_logprob=-1)]), "")
        self.assertEqual(transcript_text([SimpleNamespace(text="What are your strengths?", no_speech_prob=.1, avg_logprob=-.2)]), "What are your strengths?")

    def test_meeting_uses_light_profile_without_interview_prompt(self):
        options = transcription_options("en", "", "meeting")
        self.assertEqual(options["beam_size"], 1)
        self.assertEqual(options["temperature"], (0.0, 0.2, 0.4))
        self.assertEqual(options["max_new_tokens"], 128)
        self.assertIsNone(options["hotwords"])
        self.assertNotIn("interview", options["initial_prompt"].lower())

    def test_meeting_accepts_explicit_short_vocabulary_without_interview_terms(self):
        options = transcription_options("en", "Sample, assignment ID, ESB, enum", "meeting")
        self.assertIn("assignment ID", options["hotwords"])
        self.assertIn("ESB", options["hotwords"])
        self.assertNotIn("ASP.NET", options["hotwords"])

    def test_loop_is_collapsed_but_short_repeats_are_kept(self):
        from transcriber import collapse_repetition
        looped = "Okay then " + "you know, " * 40 + "this is the end"
        self.assertEqual(collapse_repetition(looped), "Okay then you know, you know, this is the end")
        self.assertEqual(collapse_repetition("no no no, I know, you know, you know it"), "no no no, I know, you know, you know it")

    def test_default_hotwords_are_generic_and_extra_hotwords_are_additive(self):
        base = transcription_options("en", "", "interview")["hotwords"]
        extra = transcription_options("en", "", "interview", "FictionalTerm")["hotwords"]
        self.assertNotIn("FictionalTerm", base)
        self.assertIn("FictionalTerm", extra)
        self.assertTrue(extra.startswith(base.split()[0]))

    def test_interview_keeps_existing_decoding_profile(self):
        options = transcription_options("en", "", "interview")
        self.assertEqual(options["beam_size"], 2)
        self.assertNotIn("temperature", options)
        self.assertNotIn("max_new_tokens", options)
        self.assertIn("SOLID", options["hotwords"])

    def test_worker_tuning_returns_safe_metadata_dict(self):
        from transcriber import tune_worker_process
        info = tune_worker_process()
        self.assertIsInstance(info, dict)
        for key in ("applied", "priority", "highQos", "pcoreCount", "affinityApplied"):
            self.assertIn(key, info)

    def test_default_whisper_model_is_multilingual_and_explicit_config_is_preserved(self):
        from transcriber import resolve_configured_model, resolve_model_for_language
        self.assertEqual(resolve_configured_model({}), "small")
        self.assertEqual(resolve_configured_model({"WHISPER_MODEL": "   "}), "small")
        self.assertEqual(resolve_configured_model({"WHISPER_MODEL": "base"}), "base")
        self.assertEqual(resolve_configured_model({"WHISPER_MODEL": "small.en"}), "small.en")
        # Default multilingual model handles both EN and PT without switching
        self.assertEqual(resolve_model_for_language("small", "en"), "small")
        self.assertEqual(resolve_model_for_language("small", "pt"), "small")
        # Explicit multilingual model is always preserved
        self.assertEqual(resolve_model_for_language("base", "en"), "base")
        self.assertEqual(resolve_model_for_language("base", "pt"), "base")
        # Explicit English-only model stays .en for EN and falls back to multilingual for PT/auto
        self.assertEqual(resolve_model_for_language("small.en", "en"), "small.en")
        self.assertEqual(resolve_model_for_language("small.en", "pt"), "small")
        self.assertEqual(resolve_model_for_language("base.en", "pt"), "base")
        self.assertEqual(resolve_model_for_language("tiny.en", None), "tiny")
        self.assertEqual(resolve_model_for_language("distil-small.en", "pt"), "small")

    def test_portuguese_interview_options_use_pt_language_and_prompt(self):
        options = transcription_options("pt", "Angular, .NET", "interview")
        self.assertEqual(options["language"], "pt")
        self.assertIn("entrevista", options["initial_prompt"].lower())
        self.assertEqual(options["hotwords"], "Angular .NET")


if __name__ == "__main__":
    unittest.main()
