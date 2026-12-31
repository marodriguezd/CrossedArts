from pydantic import BaseModel, Field


class InboxAcceptRequest(BaseModel):
    """Accept one inbox file into the library (V6a).

    `device` and `file` name what the inbox listing showed (the
    device is addressed by its inbox folder name, the form the
    listing returns); `folder` is the single folder under the
    library root the file moves into. All three are validated as
    strict path segments by the endpoint, in the API's unified
    error format — not by pydantic — like the loose-file import.
    """

    device: str = Field(..., description="Inbox folder of the sending device")
    file: str = Field(..., description="File name inside that folder")
    folder: str = Field(..., description="Destination folder under the library root")
