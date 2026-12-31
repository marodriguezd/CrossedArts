from pydantic import BaseModel, Field


class PlaybackTicketRequest(BaseModel):
    """Mint a playback ticket (V5a) for one ladder rung of one asset.

    `via` is validated by the endpoint against the ladder, not by the
    schema: an unknown or unavailable rung must answer in the API's
    unified error format, not in pydantic's 422 shape.
    """

    via: str = Field(default="serve", description="Ladder rung: serve, remux or transcode")
