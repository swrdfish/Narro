// Kitten TTS 2 Nano and Mini (KittenML, Apache-2.0): the files Narro downloads and the voices each
// language has. Generated from the models' own config.json and the Hugging Face API at the pinned
// revisions below, so every download is an immutable file checked against its SHA-256 (the Git LFS
// digest the Hub reports; the small JSON files hashed from the pinned copies). Voices are
// [key in voices_<lang>.npz, name, description]. Source: https://huggingface.co/KittenML/kitten-tts-2-nano
// and https://huggingface.co/KittenML/kitten-tts-2-mini (revisions of 18 November 2026).
export const KITTEN2_MODELS = {
  "kitten-2-nano": {
    "name": "Kitten TTS 2 Nano",
    "repo": "KittenML/kitten-tts-2-nano",
    "revision": "0843ae614780b04e4260c91b601e374c4b81250d",
    "phonemizer": "v1",
    "sampleRate": 24000,
    "vocab": {
      "file": "vocab.json",
      "sha256": "f96ba7baac25095152c28d9d23bca33685cd7411aad802f9fb1c9a3d2b06d046",
      "bytes": 1313
    },
    "lexicon": {
      "file": "g2p/cmu_misaki_us.json",
      "sha256": "ae564e1a76df3501058a5ec99d135d016759c9475042fb6c3811374daee1ef04",
      "bytes": 3418388
    },
    "languages": {
      "en": {
        "models": {
          "int8": {
            "file": "kitten_tts_2_nano_en.onnx",
            "sha256": "3a63a18b3f5cb1dbd99d7f53cb60fdb995e23a21e98d21f9f32d378668dab98e",
            "bytes": 17364795
          },
          "int4": {
            "file": "kitten_tts_2_nano_en_int4.onnx",
            "sha256": "f6a5c905c0cdc079c224dd569e934dd7aa1a3fd10b045624b34d3128779c21c2",
            "bytes": 8832023
          }
        },
        "voicePack": {
          "file": "voices_en.npz",
          "sha256": "8dd673489b0130f23dd32d8c8b7cd49cf454cad029eaa6f0cd8c0f386c374e3e",
          "bytes": 5224846
        },
        "voices": [
          [
            "eleanor",
            "Eleanor",
            "Somber historian (female)"
          ],
          [
            "martha",
            "Martha",
            "Weathered radio journalist (female)"
          ],
          [
            "serena",
            "Serena",
            "Gentle yoga instructor (female)"
          ],
          [
            "iris",
            "Iris",
            "Hushed museum guide (female)"
          ],
          [
            "grace",
            "Grace",
            "Soothing nurse (female)"
          ],
          [
            "edith",
            "Edith",
            "Elderly grandmother soft (female)"
          ],
          [
            "otis",
            "Otis",
            "Rumbling blues musician (male)"
          ],
          [
            "vincent",
            "Vincent",
            "Hushed museum guide (male)"
          ],
          [
            "max",
            "Max",
            "Energetic sports announcer (male)"
          ],
          [
            "danny",
            "Danny",
            "Cheerful podcast host (male)"
          ]
        ]
      },
      "de": {
        "models": {
          "int8": {
            "file": "kitten_tts_2_nano_de.onnx",
            "sha256": "ca09996f77955c3c50ac7713f4660fb1c4aa7c691a2db97ad4161942fd1127f6",
            "bytes": 17364795
          },
          "int4": {
            "file": "kitten_tts_2_nano_de_int4.onnx",
            "sha256": "74597d6263a5643563fcedbba72b718935524905926cf265d7763746b4799c87",
            "bytes": 8832665
          }
        },
        "voicePack": {
          "file": "voices_de.npz",
          "sha256": "6e2d792497a0097ce8deec3ec1ead649653dcaf7c1819faadc2789e89ac31827",
          "bytes": 2089942
        },
        "voices": [
          [
            "anna",
            "Anna",
            "Female 1"
          ],
          [
            "mia",
            "Mia",
            "Female 2"
          ],
          [
            "lukas",
            "Lukas",
            "Male 1"
          ],
          [
            "paul",
            "Paul",
            "Male 2"
          ]
        ]
      },
      "es": {
        "models": {
          "int8": {
            "file": "kitten_tts_2_nano_es.onnx",
            "sha256": "7efddfea453df71990aa8f89ba2cebb9d2e5cdba87175055cbb6af5e1079e9fa",
            "bytes": 17364795
          },
          "int4": {
            "file": "kitten_tts_2_nano_es_int4.onnx",
            "sha256": "297a4206f32ff99b235916f633cd0b6d9838e0eed2280c2b12b418448c97995c",
            "bytes": 8832919
          }
        },
        "voicePack": {
          "file": "voices_es.npz",
          "sha256": "e88542f65387a9b00700ba0b65361ac6329cfc35a97386a6cd232267f8e50052",
          "bytes": 2089950
        },
        "voices": [
          [
            "sofia",
            "Sofia",
            "Female 1"
          ],
          [
            "elena",
            "Elena",
            "Female 2"
          ],
          [
            "pablo",
            "Pablo",
            "Male 1"
          ],
          [
            "mateo",
            "Mateo",
            "Male 2"
          ]
        ]
      },
      "it": {
        "models": {
          "int8": {
            "file": "kitten_tts_2_nano_it.onnx",
            "sha256": "eb62fe46239893884f0125eb5be738f11727136f861df5881013dbd2a3ff883b",
            "bytes": 17364795
          },
          "int4": {
            "file": "kitten_tts_2_nano_it_int4.onnx",
            "sha256": "b37da4a620fbe0fd2ac64537e46fa90ce5af27d838cb37d4438f6b47247bfa56",
            "bytes": 8832665
          }
        },
        "voicePack": {
          "file": "voices_it.npz",
          "sha256": "314a0321a0764c0af60b59b71db4b2df276eb0013a797e51a03fabec6fcb9355",
          "bytes": 2089974
        },
        "voices": [
          [
            "francesca",
            "Francesca",
            "Female 1"
          ],
          [
            "alessandro",
            "Alessandro",
            "Male 1"
          ],
          [
            "giorgio",
            "Giorgio",
            "Male 2"
          ],
          [
            "davide",
            "Davide",
            "Male 3"
          ]
        ]
      },
      "pt": {
        "models": {
          "int8": {
            "file": "kitten_tts_2_nano_pt.onnx",
            "sha256": "e7797db01877d02941b755801161b209884f76648386fffdefb4fd889b550152",
            "bytes": 17364795
          },
          "int4": {
            "file": "kitten_tts_2_nano_pt_int4.onnx",
            "sha256": "5597ba35140af6742793b05be460818bf88782bb6590ed22e7c944b92017436b",
            "bytes": 8832665
          }
        },
        "voicePack": {
          "file": "voices_pt.npz",
          "sha256": "080d85a7f4d3b3ab5deb83bd7f4ba3278ef040a0be86b743ca80ad4a9e277807",
          "bytes": 2089960
        },
        "voices": [
          [
            "juliana",
            "Juliana",
            "Female 1"
          ],
          [
            "larissa",
            "Larissa",
            "Female 2"
          ],
          [
            "gustavo",
            "Gustavo",
            "Male 1"
          ],
          [
            "caio",
            "Caio",
            "Male 2"
          ]
        ]
      },
      "ru": {
        "models": {
          "int8": {
            "file": "kitten_tts_2_nano_ru.onnx",
            "sha256": "b65aebabab795be6b1ee59ac351136ae880075807760b3eebc15ce6ce99c48cf",
            "bytes": 17364795
          },
          "int4": {
            "file": "kitten_tts_2_nano_ru_int4.onnx",
            "sha256": "a699efe6ad0f891e4cb7f79c8c9361dbfac79f8f6fa01748551aa9be46b5c534",
            "bytes": 8829593
          }
        },
        "voicePack": {
          "file": "voices_ru.npz",
          "sha256": "833bb1d28a719c0ce4fd969bf1377ea03099fa1e6714949e0df5b0fd5c1bebe7",
          "bytes": 2089956
        },
        "voices": [
          [
            "olga",
            "Olga",
            "Female 1"
          ],
          [
            "tatiana",
            "Tatiana",
            "Female 2"
          ],
          [
            "sergei",
            "Sergei",
            "Male 1"
          ],
          [
            "alexei",
            "Alexei",
            "Male 2"
          ]
        ]
      },
      "hi": {
        "models": {
          "int8": {
            "file": "kitten_tts_2_nano_hi.onnx",
            "sha256": "6345d5d67974741e7e6c60f3e90bb0df0785ee759c439150755f32b5c7e138b3",
            "bytes": 17364795
          },
          "int4": {
            "file": "kitten_tts_2_nano_hi_int4.onnx",
            "sha256": "f3279d0028314d6e3658b80ebbce1dcf28e1f6618925308a25b75315d8870a08",
            "bytes": 8832665
          }
        },
        "voicePack": {
          "file": "voices_hi.npz",
          "sha256": "10a0e6474419bfda843adede81ca3cb22cfd428319a40979ecb26761fb2cce3d",
          "bytes": 2089954
        },
        "voices": [
          [
            "priya",
            "Priya",
            "Female 1"
          ],
          [
            "ananya",
            "Ananya",
            "Female 2"
          ],
          [
            "arjun",
            "Arjun",
            "Male 1"
          ],
          [
            "vikram",
            "Vikram",
            "Male 2"
          ]
        ]
      },
      "fr": {
        "models": {
          "int8": {
            "file": "kitten_tts_2_nano_fr.onnx",
            "sha256": "8fa2289b36fc15108801997a76df3c36c57cfc922c6b0276aa97e75299f904c6",
            "bytes": 17364795
          },
          "int4": {
            "file": "kitten_tts_2_nano_fr_int4.onnx",
            "sha256": "0220989ea1ce4418ea12215d3ab00c77e7718df723db3671b3bf52ae1d40f332",
            "bytes": 8832919
          }
        },
        "voicePack": {
          "file": "voices_fr.npz",
          "sha256": "0ea74dde2948acc3a5e7ebb664a2cbc0e7c6d021ffdaf3edbbb1707a35355c22",
          "bytes": 1567482
        },
        "voices": [
          [
            "juliette",
            "Juliette",
            "Female 1"
          ],
          [
            "gabriel",
            "Gabriel",
            "Male 1"
          ],
          [
            "nicolas",
            "Nicolas",
            "Male 2"
          ]
        ]
      }
    }
  },
  "kitten-2-mini": {
    "name": "Kitten TTS 2 Mini",
    "repo": "KittenML/kitten-tts-2-mini",
    "revision": "8e89ae2a718ee4bb893c67d67657e520e6112faf",
    "phonemizer": "v2",
    "sampleRate": 24000,
    "vocab": {
      "file": "vocab.json",
      "sha256": "b007200ac2a7973ac25c509f8346815076b9d9f33758cb0bfe4de99e2f58f851",
      "bytes": 1324
    },
    "lexicon": {
      "file": "g2p/cmu_misaki_us.json",
      "sha256": "ae564e1a76df3501058a5ec99d135d016759c9475042fb6c3811374daee1ef04",
      "bytes": 3418388
    },
    "languages": {
      "en": {
        "models": {
          "int8": {
            "file": "kitten_tts_2_mini.onnx",
            "sha256": "fa821c1cdd8f7fbfdbd5d1cae0a767673871d62696b85af7db059a9bd26b42d2",
            "bytes": 82711386
          },
          "int4": {
            "file": "kitten_tts_2_mini_int4.onnx",
            "sha256": "1b81e037d2381934d1c3d13dd63b5cbf7243cf78273d4135b5aa7288ff93d2a8",
            "bytes": 47468831
          }
        },
        "voicePack": {
          "file": "voices_en.npz",
          "sha256": "5c18573d075f53f6f218c2056dfc84ad10e976e81e23d55e5a7a6adc6e9135a4",
          "bytes": 5747328
        },
        "voices": [
          [
            "eleanor",
            "Eleanor",
            "Somber historian (female)"
          ],
          [
            "martha",
            "Martha",
            "Weathered radio journalist (female)"
          ],
          [
            "serena",
            "Serena",
            "Gentle yoga instructor (female)"
          ],
          [
            "iris",
            "Iris",
            "Hushed museum guide (female)"
          ],
          [
            "grace",
            "Grace",
            "Soothing nurse (female)"
          ],
          [
            "edith",
            "Edith",
            "Elderly grandmother soft (female)"
          ],
          [
            "diana",
            "Diana",
            "Stern military officer (female)"
          ],
          [
            "otis",
            "Otis",
            "Rumbling blues musician (male)"
          ],
          [
            "vincent",
            "Vincent",
            "Hushed museum guide (male)"
          ],
          [
            "max",
            "Max",
            "Energetic sports announcer (male)"
          ],
          [
            "danny",
            "Danny",
            "Cheerful podcast host (male)"
          ]
        ]
      },
      "de": {
        "models": {
          "int8": {
            "file": "kitten_tts_2_mini.onnx",
            "sha256": "fa821c1cdd8f7fbfdbd5d1cae0a767673871d62696b85af7db059a9bd26b42d2",
            "bytes": 82711386
          },
          "int4": {
            "file": "kitten_tts_2_mini_int4.onnx",
            "sha256": "1b81e037d2381934d1c3d13dd63b5cbf7243cf78273d4135b5aa7288ff93d2a8",
            "bytes": 47468831
          }
        },
        "voicePack": {
          "file": "voices_de.npz",
          "sha256": "b33f8c44a7f3968ed53aca31666bed9110d5ab0023a75dc69125f3e3218e9a9d",
          "bytes": 6792294
        },
        "voices": [
          [
            "lena",
            "Lena",
            "Female 1"
          ],
          [
            "greta",
            "Greta",
            "Female 2"
          ],
          [
            "jonas",
            "Jonas",
            "Male 1"
          ],
          [
            "felix",
            "Felix",
            "Male 2"
          ],
          [
            "eleanor",
            "Eleanor",
            "Somber historian (female)"
          ],
          [
            "martha",
            "Martha",
            "Weathered radio journalist (female)"
          ],
          [
            "serena",
            "Serena",
            "Gentle yoga instructor (female)"
          ],
          [
            "iris",
            "Iris",
            "Hushed museum guide (female)"
          ],
          [
            "grace",
            "Grace",
            "Soothing nurse (female)"
          ],
          [
            "edith",
            "Edith",
            "Elderly grandmother soft (female)"
          ],
          [
            "diana",
            "Diana",
            "Stern military officer (female)"
          ],
          [
            "otis",
            "Otis",
            "Rumbling blues musician (male)"
          ],
          [
            "vincent",
            "Vincent",
            "Hushed museum guide (male)"
          ]
        ]
      },
      "es": {
        "models": {
          "int8": {
            "file": "kitten_tts_2_mini.onnx",
            "sha256": "fa821c1cdd8f7fbfdbd5d1cae0a767673871d62696b85af7db059a9bd26b42d2",
            "bytes": 82711386
          },
          "int4": {
            "file": "kitten_tts_2_mini_int4.onnx",
            "sha256": "1b81e037d2381934d1c3d13dd63b5cbf7243cf78273d4135b5aa7288ff93d2a8",
            "bytes": 47468831
          }
        },
        "voicePack": {
          "file": "voices_es.npz",
          "sha256": "3de943ddab5eeced04a42c732d39152802df01fd94f194181a7bc5bd60d52c3b",
          "bytes": 6792300
        },
        "voices": [
          [
            "lucia",
            "Lucia",
            "Female 1"
          ],
          [
            "carmen",
            "Carmen",
            "Female 2"
          ],
          [
            "javier",
            "Javier",
            "Male 1"
          ],
          [
            "diego",
            "Diego",
            "Male 2"
          ],
          [
            "eleanor",
            "Eleanor",
            "Somber historian (female)"
          ],
          [
            "martha",
            "Martha",
            "Weathered radio journalist (female)"
          ],
          [
            "serena",
            "Serena",
            "Gentle yoga instructor (female)"
          ],
          [
            "iris",
            "Iris",
            "Hushed museum guide (female)"
          ],
          [
            "grace",
            "Grace",
            "Soothing nurse (female)"
          ],
          [
            "edith",
            "Edith",
            "Elderly grandmother soft (female)"
          ],
          [
            "diana",
            "Diana",
            "Stern military officer (female)"
          ],
          [
            "otis",
            "Otis",
            "Rumbling blues musician (male)"
          ],
          [
            "vincent",
            "Vincent",
            "Hushed museum guide (male)"
          ]
        ]
      },
      "it": {
        "models": {
          "int8": {
            "file": "kitten_tts_2_mini.onnx",
            "sha256": "fa821c1cdd8f7fbfdbd5d1cae0a767673871d62696b85af7db059a9bd26b42d2",
            "bytes": 82711386
          },
          "int4": {
            "file": "kitten_tts_2_mini_int4.onnx",
            "sha256": "1b81e037d2381934d1c3d13dd63b5cbf7243cf78273d4135b5aa7288ff93d2a8",
            "bytes": 47468831
          }
        },
        "voicePack": {
          "file": "voices_it.npz",
          "sha256": "1c9d98962dd50e240450d5316a1ad80f32d67f9b2919c9419422359d1c4333d6",
          "bytes": 6792298
        },
        "voices": [
          [
            "giulia",
            "Giulia",
            "Female 1"
          ],
          [
            "chiara",
            "Chiara",
            "Female 2"
          ],
          [
            "marco",
            "Marco",
            "Male 1"
          ],
          [
            "luca",
            "Luca",
            "Male 2"
          ],
          [
            "eleanor",
            "Eleanor",
            "Somber historian (female)"
          ],
          [
            "martha",
            "Martha",
            "Weathered radio journalist (female)"
          ],
          [
            "serena",
            "Serena",
            "Gentle yoga instructor (female)"
          ],
          [
            "iris",
            "Iris",
            "Hushed museum guide (female)"
          ],
          [
            "grace",
            "Grace",
            "Soothing nurse (female)"
          ],
          [
            "edith",
            "Edith",
            "Elderly grandmother soft (female)"
          ],
          [
            "diana",
            "Diana",
            "Stern military officer (female)"
          ],
          [
            "otis",
            "Otis",
            "Rumbling blues musician (male)"
          ],
          [
            "vincent",
            "Vincent",
            "Hushed museum guide (male)"
          ]
        ]
      },
      "pt": {
        "models": {
          "int8": {
            "file": "kitten_tts_2_mini.onnx",
            "sha256": "fa821c1cdd8f7fbfdbd5d1cae0a767673871d62696b85af7db059a9bd26b42d2",
            "bytes": 82711386
          },
          "int4": {
            "file": "kitten_tts_2_mini_int4.onnx",
            "sha256": "1b81e037d2381934d1c3d13dd63b5cbf7243cf78273d4135b5aa7288ff93d2a8",
            "bytes": 47468831
          }
        },
        "voicePack": {
          "file": "voices_pt.npz",
          "sha256": "83dc34bca3e2c454548d8d63cda7830aa22748cc1a0643fa5bdac445fe8f4f57",
          "bytes": 6792306
        },
        "voices": [
          [
            "beatriz",
            "Beatriz",
            "Female 1"
          ],
          [
            "camila",
            "Camila",
            "Female 2"
          ],
          [
            "rafael",
            "Rafael",
            "Male 1"
          ],
          [
            "thiago",
            "Thiago",
            "Male 2"
          ],
          [
            "eleanor",
            "Eleanor",
            "Somber historian (female)"
          ],
          [
            "martha",
            "Martha",
            "Weathered radio journalist (female)"
          ],
          [
            "serena",
            "Serena",
            "Gentle yoga instructor (female)"
          ],
          [
            "iris",
            "Iris",
            "Hushed museum guide (female)"
          ],
          [
            "grace",
            "Grace",
            "Soothing nurse (female)"
          ],
          [
            "edith",
            "Edith",
            "Elderly grandmother soft (female)"
          ],
          [
            "diana",
            "Diana",
            "Stern military officer (female)"
          ],
          [
            "otis",
            "Otis",
            "Rumbling blues musician (male)"
          ],
          [
            "vincent",
            "Vincent",
            "Hushed museum guide (male)"
          ]
        ]
      },
      "ru": {
        "models": {
          "int8": {
            "file": "kitten_tts_2_mini.onnx",
            "sha256": "fa821c1cdd8f7fbfdbd5d1cae0a767673871d62696b85af7db059a9bd26b42d2",
            "bytes": 82711386
          },
          "int4": {
            "file": "kitten_tts_2_mini_int4.onnx",
            "sha256": "1b81e037d2381934d1c3d13dd63b5cbf7243cf78273d4135b5aa7288ff93d2a8",
            "bytes": 47468831
          }
        },
        "voicePack": {
          "file": "voices_ru.npz",
          "sha256": "f998f1fce7b19a0714c47b99aaaa06c8ab94be13e1dfb3acf8a6a6c2b97a05f2",
          "bytes": 6792308
        },
        "voices": [
          [
            "anastasia",
            "Anastasia",
            "Female 1"
          ],
          [
            "natasha",
            "Natasha",
            "Female 2"
          ],
          [
            "dmitri",
            "Dmitri",
            "Male 1"
          ],
          [
            "ivan",
            "Ivan",
            "Male 2"
          ],
          [
            "eleanor",
            "Eleanor",
            "Somber historian (female)"
          ],
          [
            "martha",
            "Martha",
            "Weathered radio journalist (female)"
          ],
          [
            "serena",
            "Serena",
            "Gentle yoga instructor (female)"
          ],
          [
            "iris",
            "Iris",
            "Hushed museum guide (female)"
          ],
          [
            "grace",
            "Grace",
            "Soothing nurse (female)"
          ],
          [
            "edith",
            "Edith",
            "Elderly grandmother soft (female)"
          ],
          [
            "diana",
            "Diana",
            "Stern military officer (female)"
          ],
          [
            "otis",
            "Otis",
            "Rumbling blues musician (male)"
          ],
          [
            "vincent",
            "Vincent",
            "Hushed museum guide (male)"
          ]
        ]
      },
      "hi": {
        "models": {
          "int8": {
            "file": "kitten_tts_2_mini.onnx",
            "sha256": "fa821c1cdd8f7fbfdbd5d1cae0a767673871d62696b85af7db059a9bd26b42d2",
            "bytes": 82711386
          },
          "int4": {
            "file": "kitten_tts_2_mini_int4.onnx",
            "sha256": "1b81e037d2381934d1c3d13dd63b5cbf7243cf78273d4135b5aa7288ff93d2a8",
            "bytes": 47468831
          }
        },
        "voicePack": {
          "file": "voices_hi.npz",
          "sha256": "ce6d14445f10b16347daa9385f411d87f8cc73d989f5467c0fd975abdf906329",
          "bytes": 2089954
        },
        "voices": [
          [
            "priya",
            "Priya",
            "Female 1"
          ],
          [
            "ananya",
            "Ananya",
            "Female 2"
          ],
          [
            "arjun",
            "Arjun",
            "Male 1"
          ],
          [
            "vikram",
            "Vikram",
            "Male 2"
          ]
        ]
      },
      "da": {
        "models": {
          "int8": {
            "file": "kitten_tts_2_mini.onnx",
            "sha256": "fa821c1cdd8f7fbfdbd5d1cae0a767673871d62696b85af7db059a9bd26b42d2",
            "bytes": 82711386
          },
          "int4": {
            "file": "kitten_tts_2_mini_int4.onnx",
            "sha256": "1b81e037d2381934d1c3d13dd63b5cbf7243cf78273d4135b5aa7288ff93d2a8",
            "bytes": 47468831
          }
        },
        "voicePack": {
          "file": "voices_da.npz",
          "sha256": "a4d191e87175519bab110aed747ccdb48586455b9c4896aa74c2d269766d8eef",
          "bytes": 1567468
        },
        "voices": [
          [
            "freja",
            "Freja",
            "Female 1"
          ],
          [
            "mads",
            "Mads",
            "Male 1"
          ],
          [
            "rasmus",
            "Rasmus",
            "Male 2"
          ]
        ]
      },
      "fi": {
        "models": {
          "int8": {
            "file": "kitten_tts_2_mini.onnx",
            "sha256": "fa821c1cdd8f7fbfdbd5d1cae0a767673871d62696b85af7db059a9bd26b42d2",
            "bytes": 82711386
          },
          "int4": {
            "file": "kitten_tts_2_mini_int4.onnx",
            "sha256": "1b81e037d2381934d1c3d13dd63b5cbf7243cf78273d4135b5aa7288ff93d2a8",
            "bytes": 47468831
          }
        },
        "voicePack": {
          "file": "voices_fi.npz",
          "sha256": "7764dec2e1e21cae23d623e9b9ccb5d15122f1fbbc582e40fbd57c53e3ce2c73",
          "bytes": 2612426
        },
        "voices": [
          [
            "aino",
            "Aino",
            "Female 1"
          ],
          [
            "helmi",
            "Helmi",
            "Female 2"
          ],
          [
            "eero",
            "Eero",
            "Male 1"
          ],
          [
            "juho",
            "Juho",
            "Male 2"
          ],
          [
            "ville",
            "Ville",
            "Male 3"
          ]
        ]
      },
      "fr": {
        "models": {
          "int8": {
            "file": "kitten_tts_2_mini.onnx",
            "sha256": "fa821c1cdd8f7fbfdbd5d1cae0a767673871d62696b85af7db059a9bd26b42d2",
            "bytes": 82711386
          },
          "int4": {
            "file": "kitten_tts_2_mini_int4.onnx",
            "sha256": "1b81e037d2381934d1c3d13dd63b5cbf7243cf78273d4135b5aa7288ff93d2a8",
            "bytes": 47468831
          }
        },
        "voicePack": {
          "file": "voices_fr.npz",
          "sha256": "df2f679a9b3b73b6b3cf14003a782804db1a22985f68f3912859598249dcd79e",
          "bytes": 4179894
        },
        "voices": [
          [
            "camille",
            "Camille",
            "Female 1"
          ],
          [
            "chloe",
            "Chloe",
            "Female 2"
          ],
          [
            "manon",
            "Manon",
            "Female 3"
          ],
          [
            "louis",
            "Louis",
            "Male 1"
          ],
          [
            "antoine",
            "Antoine",
            "Male 2"
          ],
          [
            "julien",
            "Julien",
            "Male 3"
          ],
          [
            "mathis",
            "Mathis",
            "Male 4"
          ],
          [
            "etienne",
            "Etienne",
            "Male 5"
          ]
        ]
      },
      "ja": {
        "models": {
          "int8": {
            "file": "kitten_tts_2_mini.onnx",
            "sha256": "fa821c1cdd8f7fbfdbd5d1cae0a767673871d62696b85af7db059a9bd26b42d2",
            "bytes": 82711386
          },
          "int4": {
            "file": "kitten_tts_2_mini_int4.onnx",
            "sha256": "1b81e037d2381934d1c3d13dd63b5cbf7243cf78273d4135b5aa7288ff93d2a8",
            "bytes": 47468831
          }
        },
        "voicePack": {
          "file": "voices_ja.npz",
          "sha256": "17293773d30660c39120541586451aa66c0a8e8b58590e38381e22dc1bf6d271",
          "bytes": 2612432
        },
        "voices": [
          [
            "yuki",
            "Yuki",
            "Female 1"
          ],
          [
            "sakura",
            "Sakura",
            "Female 2"
          ],
          [
            "haruka",
            "Haruka",
            "Female 3"
          ],
          [
            "aoi",
            "Aoi",
            "Female 4"
          ],
          [
            "haruto",
            "Haruto",
            "Male 1"
          ]
        ]
      },
      "ko": {
        "models": {
          "int8": {
            "file": "kitten_tts_2_mini.onnx",
            "sha256": "fa821c1cdd8f7fbfdbd5d1cae0a767673871d62696b85af7db059a9bd26b42d2",
            "bytes": 82711386
          },
          "int4": {
            "file": "kitten_tts_2_mini_int4.onnx",
            "sha256": "1b81e037d2381934d1c3d13dd63b5cbf7243cf78273d4135b5aa7288ff93d2a8",
            "bytes": 47468831
          }
        },
        "voicePack": {
          "file": "voices_ko.npz",
          "sha256": "d3d5295000153ad90f7a321769cd4647b8db42612feaf6e3d6e765f1c35b9daf",
          "bytes": 1567476
        },
        "voices": [
          [
            "seoyeon",
            "Seoyeon",
            "Female 1"
          ],
          [
            "minjun",
            "Minjun",
            "Male 1"
          ],
          [
            "jihoon",
            "Jihoon",
            "Male 2"
          ]
        ]
      },
      "nl": {
        "models": {
          "int8": {
            "file": "kitten_tts_2_mini.onnx",
            "sha256": "fa821c1cdd8f7fbfdbd5d1cae0a767673871d62696b85af7db059a9bd26b42d2",
            "bytes": 82711386
          },
          "int4": {
            "file": "kitten_tts_2_mini_int4.onnx",
            "sha256": "1b81e037d2381934d1c3d13dd63b5cbf7243cf78273d4135b5aa7288ff93d2a8",
            "bytes": 47468831
          }
        },
        "voicePack": {
          "file": "voices_nl.npz",
          "sha256": "d1862bfe3554d1c47d22dc44ed943335ba695cbbe6d5324a129365fadf22238d",
          "bytes": 2612428
        },
        "voices": [
          [
            "sanne",
            "Sanne",
            "Female 1"
          ],
          [
            "fenna",
            "Fenna",
            "Female 2"
          ],
          [
            "daan",
            "Daan",
            "Male 1"
          ],
          [
            "bram",
            "Bram",
            "Male 2"
          ],
          [
            "joris",
            "Joris",
            "Male 3"
          ]
        ]
      },
      "sv": {
        "models": {
          "int8": {
            "file": "kitten_tts_2_mini.onnx",
            "sha256": "fa821c1cdd8f7fbfdbd5d1cae0a767673871d62696b85af7db059a9bd26b42d2",
            "bytes": 82711386
          },
          "int4": {
            "file": "kitten_tts_2_mini_int4.onnx",
            "sha256": "1b81e037d2381934d1c3d13dd63b5cbf7243cf78273d4135b5aa7288ff93d2a8",
            "bytes": 47468831
          }
        },
        "voicePack": {
          "file": "voices_sv.npz",
          "sha256": "73c6b92a0be1c970bd0334b0099a57354057930c40911d17c6dfc0347c6b1cba",
          "bytes": 1567468
        },
        "voices": [
          [
            "astrid",
            "Astrid",
            "Female 1"
          ],
          [
            "elsa",
            "Elsa",
            "Female 2"
          ],
          [
            "oskar",
            "Oskar",
            "Male 1"
          ]
        ]
      },
      "sw": {
        "models": {
          "int8": {
            "file": "kitten_tts_2_mini.onnx",
            "sha256": "fa821c1cdd8f7fbfdbd5d1cae0a767673871d62696b85af7db059a9bd26b42d2",
            "bytes": 82711386
          },
          "int4": {
            "file": "kitten_tts_2_mini_int4.onnx",
            "sha256": "1b81e037d2381934d1c3d13dd63b5cbf7243cf78273d4135b5aa7288ff93d2a8",
            "bytes": 47468831
          }
        },
        "voicePack": {
          "file": "voices_sw.npz",
          "sha256": "809450b8dc88cae0e042ad935c1e5751b9a2448a2251c51f29285cc6d3f46e09",
          "bytes": 2089952
        },
        "voices": [
          [
            "zawadi",
            "Zawadi",
            "Female 1"
          ],
          [
            "neema",
            "Neema",
            "Female 2"
          ],
          [
            "baraka",
            "Baraka",
            "Male 1"
          ],
          [
            "juma",
            "Juma",
            "Male 2"
          ]
        ]
      },
      "tr": {
        "models": {
          "int8": {
            "file": "kitten_tts_2_mini.onnx",
            "sha256": "fa821c1cdd8f7fbfdbd5d1cae0a767673871d62696b85af7db059a9bd26b42d2",
            "bytes": 82711386
          },
          "int4": {
            "file": "kitten_tts_2_mini_int4.onnx",
            "sha256": "1b81e037d2381934d1c3d13dd63b5cbf7243cf78273d4135b5aa7288ff93d2a8",
            "bytes": 47468831
          }
        },
        "voicePack": {
          "file": "voices_tr.npz",
          "sha256": "d2af4c7636381c26ad3252002021cbacef130b401e45ed5d4ee079f901b61920",
          "bytes": 1044986
        },
        "voices": [
          [
            "elif",
            "Elif",
            "Female 1"
          ],
          [
            "zeynep",
            "Zeynep",
            "Female 2"
          ]
        ]
      }
    }
  }
};
