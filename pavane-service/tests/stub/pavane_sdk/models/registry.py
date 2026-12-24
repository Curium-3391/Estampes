class ModelRegistry:
    @classmethod
    def from_env(cls):
        return cls()

    def describe(self):
        return [{"id": "level1", "backend": "level1", "sha256": "sha256:stub", "corners": []}]
