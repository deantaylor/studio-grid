{
  "patcher": {
    "fileversion": 1,
    "appversion": {
      "major": 8,
      "minor": 6,
      "revision": 0,
      "architecture": "arm64",
      "modernui": 1
    },
    "classnamespace": "box",
    "rect": [
      100.0,
      100.0,
      460.0,
      499.0
    ],
    "openinpresentation": 1,
    "devicewidth": 250.0,
    "boxes": [
      {
        "box": {
          "id": "title",
          "maxclass": "comment",
          "text": "Studio Grid Bridge",
          "patching_rect": [
            12.0,
            12.0,
            226.0,
            24.0
          ],
          "presentation": 1,
          "presentation_rect": [
            12.0,
            12.0,
            226.0,
            24.0
          ],
          "fontsize": 16.0,
          "numinlets": 1,
          "numoutlets": 0
        }
      },
      {
        "box": {
          "id": "status",
          "maxclass": "comment",
          "text": "Starting bridge…",
          "patching_rect": [
            12.0,
            47.0,
            226.0,
            50.0
          ],
          "presentation": 1,
          "presentation_rect": [
            12.0,
            47.0,
            226.0,
            50.0
          ],
          "fontsize": 12.0,
          "numinlets": 1,
          "numoutlets": 0
        }
      },
      {
        "box": {
          "id": "hint",
          "maxclass": "comment",
          "text": "Reconnect in Studio Grid → Settings → Adapters",
          "patching_rect": [
            12.0,
            107.0,
            226.0,
            40.0
          ],
          "presentation": 1,
          "presentation_rect": [
            12.0,
            107.0,
            226.0,
            40.0
          ],
          "fontsize": 11.0,
          "numinlets": 1,
          "numoutlets": 0
        }
      },
      {
        "box": {
          "id": "midi-in",
          "maxclass": "newobj",
          "text": "midiin",
          "patching_rect": [
            280.0,
            30.0,
            50.0,
            22.0
          ],
          "numinlets": 1,
          "numoutlets": 1,
          "outlettype": [
            "int"
          ]
        }
      },
      {
        "box": {
          "id": "midi-out",
          "maxclass": "newobj",
          "text": "midiout",
          "patching_rect": [
            280.0,
            88.0,
            58.0,
            22.0
          ],
          "numinlets": 1,
          "numoutlets": 0,
          "outlettype": []
        }
      },
      {
        "box": {
          "id": "load",
          "maxclass": "newobj",
          "text": "live.thisdevice",
          "patching_rect": [
            12.0,
            208.0,
            110.0,
            22.0
          ],
          "numinlets": 1,
          "numoutlets": 3,
          "outlettype": [
            "bang",
            "int",
            "int"
          ]
        }
      },
      {
        "box": {
          "id": "defer",
          "maxclass": "newobj",
          "text": "deferlow",
          "patching_rect": [
            12.0,
            245.0,
            70.0,
            22.0
          ],
          "numinlets": 1,
          "numoutlets": 1,
          "outlettype": [
            ""
          ]
        }
      },
      {
        "box": {
          "id": "init",
          "maxclass": "message",
          "text": "init",
          "patching_rect": [
            12.0,
            282.0,
            39.0,
            22.0
          ],
          "numinlets": 2,
          "numoutlets": 1,
          "outlettype": [
            ""
          ]
        }
      },
      {
        "box": {
          "id": "live",
          "maxclass": "newobj",
          "text": "js studio-grid-live.js",
          "patching_rect": [
            12.0,
            329.0,
            149.0,
            22.0
          ],
          "numinlets": 1,
          "numoutlets": 1,
          "outlettype": [
            ""
          ]
        }
      },
      {
        "box": {
          "id": "node",
          "maxclass": "newobj",
          "text": "node.script studio-grid-network.js @defer 1",
          "patching_rect": [
            12.0,
            370.0,
            310.0,
            22.0
          ],
          "numinlets": 1,
          "numoutlets": 2,
          "outlettype": [
            "",
            "dictionary"
          ]
        }
      },
      {
        "box": {
          "id": "route",
          "maxclass": "newobj",
          "text": "route request status",
          "patching_rect": [
            12.0,
            412.0,
            134.0,
            22.0
          ],
          "numinlets": 1,
          "numoutlets": 3,
          "outlettype": [
            "",
            "",
            ""
          ]
        }
      },
      {
        "box": {
          "id": "request",
          "maxclass": "newobj",
          "text": "prepend request",
          "patching_rect": [
            12.0,
            452.0,
            103.0,
            22.0
          ],
          "numinlets": 1,
          "numoutlets": 1,
          "outlettype": [
            ""
          ]
        }
      },
      {
        "box": {
          "id": "set",
          "maxclass": "newobj",
          "text": "prepend set",
          "patching_rect": [
            166.0,
            452.0,
            81.0,
            22.0
          ],
          "numinlets": 1,
          "numoutlets": 1,
          "outlettype": [
            ""
          ]
        }
      },
      {
        "box": {
          "id": "start",
          "maxclass": "message",
          "text": "script start",
          "patching_rect": [
            12,
            144,
            90,
            20
          ],
          "presentation": 1,
          "presentation_rect": [
            12,
            144,
            90,
            20
          ],
          "numinlets": 2,
          "numoutlets": 1,
          "outlettype": [
            ""
          ]
        }
      },
      {
        "box": {
          "id": "diagnostic",
          "maxclass": "newobj",
          "text": "print studio-grid-bridge",
          "patching_rect": [
            220,
            412,
            150,
            22
          ],
          "numinlets": 1,
          "numoutlets": 0
        }
      }
    ],
    "lines": [
      {
        "patchline": {
          "source": [
            "midi-in",
            0
          ],
          "destination": [
            "midi-out",
            0
          ]
        }
      },
      {
        "patchline": {
          "source": [
            "load",
            0
          ],
          "destination": [
            "defer",
            0
          ]
        }
      },
      {
        "patchline": {
          "source": [
            "defer",
            0
          ],
          "destination": [
            "init",
            0
          ]
        }
      },
      {
        "patchline": {
          "source": [
            "init",
            0
          ],
          "destination": [
            "live",
            0
          ]
        }
      },
      {
        "patchline": {
          "source": [
            "live",
            0
          ],
          "destination": [
            "node",
            0
          ]
        }
      },
      {
        "patchline": {
          "source": [
            "node",
            0
          ],
          "destination": [
            "route",
            0
          ]
        }
      },
      {
        "patchline": {
          "source": [
            "route",
            0
          ],
          "destination": [
            "request",
            0
          ]
        }
      },
      {
        "patchline": {
          "source": [
            "request",
            0
          ],
          "destination": [
            "live",
            0
          ]
        }
      },
      {
        "patchline": {
          "source": [
            "route",
            1
          ],
          "destination": [
            "set",
            0
          ]
        }
      },
      {
        "patchline": {
          "source": [
            "set",
            0
          ],
          "destination": [
            "status",
            0
          ]
        }
      },
      {
        "patchline": {
          "source": [
            "start",
            0
          ],
          "destination": [
            "node",
            0
          ]
        }
      },
      {
        "patchline": {
          "source": [
            "node",
            1
          ],
          "destination": [
            "diagnostic",
            0
          ]
        }
      },
      {
        "patchline": {
          "source": [
            "defer",
            0
          ],
          "destination": [
            "start",
            0
          ]
        }
      }
    ],
    "autosave": 0
  }
}
