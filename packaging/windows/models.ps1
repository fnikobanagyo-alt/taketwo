# The model files the Rust engine reads from TAKETWO_MODELS (real.rs, qwen.rs, encoder.rs), each from its
# public source at a pinned revision. The official Qwen files hold the same weights as the Mac's converted copy.
# Not listed: the two Sidon files (studio restoration); without them the engine takes the plain path.

$Qwen = "https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-Base/resolve/fd4b254389122332181a7c3db7f27e918eec64e3"

function Model($Path, $Url, $Size, $Sha256) {
    New-Object psobject -Property @{ Path = $Path; Url = $Url; Size = [long]$Size; Sha256 = $Sha256 }
}
function QwenFile($Name, $Size, $Sha256) {
    Model ("qwen3-tts-1.7b-base\" + $Name.Replace("/", "\")) "$Qwen/$Name" $Size $Sha256
}

$TakeTwoModels = @(
    (QwenFile "config.json" 4494 "b4f01752d15a488abde3e1ab44723ae4f4b9e68a4037257b098b3737893cc1f9"),
    (QwenFile "generation_config.json" 245 "f1b90b4513f3b34c62851049e2492d7b4c5940daf1276f89c82b8ef04127f3aa"),
    (QwenFile "merges.txt" 1671839 "599bab54075088774b1733fde865d5bd747cbcc7a547c5bc12610e874e26f5e3"),
    (QwenFile "model.safetensors" 3857413744 "38fc7fc51c5e776e840414b6fd443962e9411b9654888fd7913e4da643cb857c"),
    (QwenFile "preprocessor_config.json" 127 "efdde1022ea9d76928bf7a9cd53139138f5ba2e466e837f08f6105ab1af1c119"),
    (QwenFile "speech_tokenizer/config.json" 2336 "ee65bb901c876664ab8707c487157aa1a6ee57c65969b28fb5ec9dc211e68167"),
    (QwenFile "speech_tokenizer/configuration.json" 76 "6bc26d64eb5024b4d1dab5a52371958b429256d6c9d59787f1f5294a54e0cebd"),
    (QwenFile "speech_tokenizer/model.safetensors" 682293092 "836b7b357f5ea43e889936a3709af68dfe3751881acefe4ecf0dbd30ba571258"),
    (QwenFile "speech_tokenizer/preprocessor_config.json" 234 "fcb3805e597e786d4067706e602f6688524640f8d3396790e2e09b5942fcbdfb"),
    (QwenFile "tokenizer_config.json" 7344 "dc3c31c3bdaedd5016382bb3cbe07323026775ad51f5a4fb564505992ae4a670"),
    (QwenFile "vocab.json" 2776833 "ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910"),
    (Model "ggml-large-v3-turbo.bin" "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-large-v3-turbo.bin" 1624555275 "1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69"),
    (Model "voice-encoder\ve.safetensors" "https://huggingface.co/ResembleAI/chatterbox/resolve/5bb1f6ee58e50c3b8d408bc82a6d3740c2db6e18/ve.safetensors" 5695784 "f0921cab452fa278bc25cd23ffd59d36f816d7dc5181dd1bef9751a7fb61f63c")
)
