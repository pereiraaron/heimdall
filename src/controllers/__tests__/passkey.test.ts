import { Response } from "express";
import {
  generateRegistrationOptions,
  verifyRegistration,
  generateAuthenticationOptions,
  verifyAuthentication,
  listCredentials,
  updateCredential,
  deleteCredential,
  optOutPasskey,
} from "../passkey";
import {
  User,
  UserProjectMembership,
  PasskeyCredential,
  WebAuthnChallenge,
  RefreshToken,
  Project,
} from "../../models";
import { AuthRequest, ApiKeyRequest, MembershipRole, MembershipStatus } from "../../types";

jest.mock("../../models", () => ({
  User: {
    findById: jest.fn(),
    findOne: jest.fn(),
  },
  UserProjectMembership: {
    findOne: jest.fn(),
    findOneAndUpdate: jest.fn(),
  },
  PasskeyCredential: {
    find: jest.fn(),
    findOne: jest.fn(),
    findOneAndUpdate: jest.fn(),
    findOneAndDelete: jest.fn(),
    create: jest.fn(),
  },
  WebAuthnChallenge: {
    create: jest.fn(),
    findOneAndDelete: jest.fn(),
  },
  RefreshToken: {
    create: jest.fn(),
  },
  Project: {
    findById: jest.fn(),
  },
}));

jest.mock("@simplewebauthn/server", () => ({
  generateRegistrationOptions: jest.fn(),
  verifyRegistrationResponse: jest.fn(),
  generateAuthenticationOptions: jest.fn(),
  verifyAuthenticationResponse: jest.fn(),
}));

jest.mock("jsonwebtoken", () => ({
  sign: jest.fn().mockReturnValue("test-access-token"),
}));

const simpleWebAuthn = require("@simplewebauthn/server");

describe("Passkey Controller", () => {
  let responseJson: jest.Mock;
  let responseStatus: jest.Mock;
  let responseSend: jest.Mock;
  const originalEnv = process.env;

  beforeEach(() => {
    responseJson = jest.fn().mockReturnThis();
    responseSend = jest.fn().mockReturnThis();
    responseStatus = jest.fn().mockReturnValue({ json: responseJson, send: responseSend });

    process.env = {
      ...originalEnv,
      JWT_SECRET: "test-secret",
      WEBAUTHN_RP_ID: "localhost",
      WEBAUTHN_RP_NAME: "Heimdall",
      WEBAUTHN_ORIGIN: "http://localhost:3000",
    };
    jest.clearAllMocks();

    // Default: project has no per-project WebAuthn config, falls back to env vars
    (Project.findById as jest.Mock).mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue(null),
      }),
    });

    // Default chainable mocks for User.findById and UserProjectMembership.findOne
    (User.findById as jest.Mock).mockReturnValue({
      select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(null) }),
    });
    (UserProjectMembership.findOne as jest.Mock).mockReturnValue({
      lean: jest.fn().mockResolvedValue(null),
    });
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  describe("generateRegistrationOptions", () => {
    const mockReq: Partial<AuthRequest> = {
      user: {
        id: "user123",
        email: "test@example.com",
        role: MembershipRole.Member,
        projectId: "project-123",
        membershipId: "membership123",
      },
      get: jest.fn(),
    };

    it("should return 200 with registration options", async () => {
      (User.findById as jest.Mock).mockReturnValueOnce({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({ _id: "user123", email: "test@example.com" }),
        }),
      });
      (PasskeyCredential.find as jest.Mock).mockReturnValueOnce({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue([]),
        }),
      });
      simpleWebAuthn.generateRegistrationOptions.mockResolvedValueOnce({
        challenge: "test-challenge",
        rp: { name: "Heimdall", id: "localhost" },
      });
      (WebAuthnChallenge.create as jest.Mock).mockResolvedValueOnce({
        _id: "64b7f0c2a1b2c3d4e5f60123",
      });

      await generateRegistrationOptions(
        mockReq as AuthRequest,
        { status: responseStatus } as unknown as Response
      );

      expect(responseStatus).toHaveBeenCalledWith(200);
      expect(responseJson).toHaveBeenCalledWith(
        expect.objectContaining({
          options: expect.objectContaining({ challenge: "test-challenge" }),
          challengeId: "64b7f0c2a1b2c3d4e5f60123",
        })
      );
    });

    it("should return 404 if user not found", async () => {
      (User.findById as jest.Mock).mockReturnValueOnce({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(null),
        }),
      });
      (PasskeyCredential.find as jest.Mock).mockReturnValueOnce({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue([]),
        }),
      });

      await generateRegistrationOptions(
        mockReq as AuthRequest,
        { status: responseStatus } as unknown as Response
      );

      expect(responseStatus).toHaveBeenCalledWith(404);
    });

    it("should return 500 on error", async () => {
      (User.findById as jest.Mock).mockReturnValueOnce({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockRejectedValue(new Error("DB error")),
        }),
      });
      (PasskeyCredential.find as jest.Mock).mockReturnValueOnce({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue([]),
        }),
      });

      await generateRegistrationOptions(
        mockReq as AuthRequest,
        { status: responseStatus } as unknown as Response
      );

      expect(responseStatus).toHaveBeenCalledWith(500);
    });
  });

  describe("verifyRegistration", () => {
    const mockReq: Partial<AuthRequest> = {
      user: {
        id: "user123",
        email: "test@example.com",
        role: MembershipRole.Member,
        projectId: "project-123",
        membershipId: "membership123",
      },
      body: {
        challengeId: "64b7f0c2a1b2c3d4e5f60123",
        credential: { id: "cred-id", response: { transports: ["internal"] } },
        name: "My Passkey",
      },
    };

    it("should return 201 on successful registration", async () => {
      (WebAuthnChallenge.findOneAndDelete as jest.Mock).mockResolvedValueOnce({
        challenge: "test-challenge",
      });
      simpleWebAuthn.verifyRegistrationResponse.mockResolvedValueOnce({
        verified: true,
        registrationInfo: {
          credential: {
            id: "Y3JlZC1pZA",
            publicKey: new Uint8Array([1, 2, 3]),
            counter: 0,
          },
          credentialDeviceType: "multiDevice",
          credentialBackedUp: true,
        },
      });
      (PasskeyCredential.create as jest.Mock).mockResolvedValueOnce({
        _id: "passkey-123",
        name: "My Passkey",
        deviceType: "multiDevice",
        backedUp: true,
      });

      await verifyRegistration(
        mockReq as AuthRequest,
        { status: responseStatus } as unknown as Response
      );

      expect(responseStatus).toHaveBeenCalledWith(201);
      expect(responseJson).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "Passkey registered successfully",
          credential: expect.objectContaining({ id: "passkey-123", name: "My Passkey" }),
        })
      );
    });

    it("should return 400 if challengeId or credential is missing", async () => {
      const req: Partial<AuthRequest> = {
        ...mockReq,
        body: {},
      };

      await verifyRegistration(
        req as AuthRequest,
        { status: responseStatus } as unknown as Response
      );

      expect(responseStatus).toHaveBeenCalledWith(400);
    });

    it("should return 400 if challenge not found", async () => {
      (WebAuthnChallenge.findOneAndDelete as jest.Mock).mockResolvedValueOnce(null);

      await verifyRegistration(
        mockReq as AuthRequest,
        { status: responseStatus } as unknown as Response
      );

      expect(responseStatus).toHaveBeenCalledWith(400);
    });

    it("should return 400 if verification fails", async () => {
      (WebAuthnChallenge.findOneAndDelete as jest.Mock).mockResolvedValueOnce({
        challenge: "test-challenge",
      });
      simpleWebAuthn.verifyRegistrationResponse.mockResolvedValueOnce({
        verified: false,
      });

      await verifyRegistration(
        mockReq as AuthRequest,
        { status: responseStatus } as unknown as Response
      );

      expect(responseStatus).toHaveBeenCalledWith(400);
    });
  });

  describe("generateAuthenticationOptions", () => {
    it("should reject an email that is not a string before querying", async () => {
      const req: Partial<ApiKeyRequest> = {
        body: { email: { $regex: "^a" } },
        projectId: "project-123",
        get: jest.fn(),
      };

      await generateAuthenticationOptions(
        req as ApiKeyRequest,
        { status: responseStatus } as unknown as Response
      );

      expect(responseStatus).toHaveBeenCalledWith(400);
      expect(User.findOne).not.toHaveBeenCalled();
    });

    it("should return 200 with authentication options (no email)", async () => {
      const mockReq: Partial<ApiKeyRequest> = {
        body: {},
        projectId: "project-123",
        get: jest.fn(),
      };

      simpleWebAuthn.generateAuthenticationOptions.mockResolvedValueOnce({
        challenge: "auth-challenge",
      });
      (WebAuthnChallenge.create as jest.Mock).mockResolvedValueOnce({
        _id: "64b7f0c2a1b2c3d4e5f60456",
      });

      await generateAuthenticationOptions(
        mockReq as ApiKeyRequest,
        { status: responseStatus } as unknown as Response
      );

      expect(responseStatus).toHaveBeenCalledWith(200);
      expect(responseJson).toHaveBeenCalledWith(
        expect.objectContaining({
          options: expect.objectContaining({ challenge: "auth-challenge" }),
          challengeId: "64b7f0c2a1b2c3d4e5f60456",
        })
      );
    });

    it("should return 200 with scoped credentials when email provided", async () => {
      const mockReq: Partial<ApiKeyRequest> = {
        body: { email: "test@example.com" },
        projectId: "project-123",
        get: jest.fn(),
      };

      (User.findOne as jest.Mock).mockReturnValueOnce({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({
            _id: { toString: () => "user123" },
            email: "test@example.com",
          }),
        }),
      });
      (PasskeyCredential.find as jest.Mock).mockReturnValueOnce({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue([{ credentialId: "cred-1", transports: ["internal"] }]),
        }),
      });
      simpleWebAuthn.generateAuthenticationOptions.mockResolvedValueOnce({
        challenge: "auth-challenge",
      });
      (WebAuthnChallenge.create as jest.Mock).mockResolvedValueOnce({
        _id: "64b7f0c2a1b2c3d4e5f60789",
      });

      await generateAuthenticationOptions(
        mockReq as ApiKeyRequest,
        { status: responseStatus } as unknown as Response
      );

      expect(responseStatus).toHaveBeenCalledWith(200);
    });

    it("should return 500 on error", async () => {
      const mockReq: Partial<ApiKeyRequest> = {
        body: {},
        projectId: "project-123",
        get: jest.fn(),
      };

      simpleWebAuthn.generateAuthenticationOptions.mockRejectedValueOnce(
        new Error("WebAuthn error")
      );

      await generateAuthenticationOptions(
        mockReq as ApiKeyRequest,
        { status: responseStatus } as unknown as Response
      );

      expect(responseStatus).toHaveBeenCalledWith(500);
    });
  });

  describe("verifyAuthentication", () => {
    const mockReq: Partial<ApiKeyRequest> = {
      body: {
        challengeId: "64b7f0c2a1b2c3d4e5f60123",
        credential: { id: "Y3JlZC1pZA", response: {} },
      },
      projectId: "project-123",
    };

    it("should return 200 with tokens on successful passkey login", async () => {
      (WebAuthnChallenge.findOneAndDelete as jest.Mock).mockResolvedValueOnce({
        challenge: "auth-challenge",
      });
      (PasskeyCredential.findOne as jest.Mock).mockResolvedValueOnce({
        credentialId: "Y3JlZC1pZA",
        publicKey: Buffer.from([1, 2, 3]),
        counter: 0,
        transports: ["internal"],
        userId: "user123",
        save: jest.fn(),
      });
      simpleWebAuthn.verifyAuthenticationResponse.mockResolvedValueOnce({
        verified: true,
        authenticationInfo: { newCounter: 1 },
      });
      (User.findById as jest.Mock).mockReturnValueOnce({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({
            _id: { toString: () => "user123" },
            email: "test@example.com",
            username: "testuser",
          }),
        }),
      });
      (UserProjectMembership.findOne as jest.Mock).mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue({
          _id: { toString: () => "membership123" },
          role: MembershipRole.Member,
          status: MembershipStatus.Active,
        }),
      });
      (RefreshToken.create as jest.Mock).mockResolvedValueOnce({});

      await verifyAuthentication(
        mockReq as ApiKeyRequest,
        { status: responseStatus } as unknown as Response
      );

      expect(responseStatus).toHaveBeenCalledWith(200);
      expect(responseJson).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "Login successful",
          accessToken: expect.any(String),
          refreshToken: expect.any(String),
        })
      );
    });

    it("should return 400 if challengeId or credential is missing", async () => {
      const req: Partial<ApiKeyRequest> = {
        body: {},
        projectId: "project-123",
      };

      await verifyAuthentication(
        req as ApiKeyRequest,
        { status: responseStatus } as unknown as Response
      );

      expect(responseStatus).toHaveBeenCalledWith(400);
    });

    it("should return 401 if the account is disabled", async () => {
      (WebAuthnChallenge.findOneAndDelete as jest.Mock).mockResolvedValueOnce({
        challenge: "auth-challenge",
      });
      (PasskeyCredential.findOne as jest.Mock).mockResolvedValueOnce({
        credentialId: "Y3JlZC1pZA",
        publicKey: Buffer.from([1, 2, 3]),
        counter: 0,
        transports: ["internal"],
        userId: "user123",
        save: jest.fn(),
      });
      simpleWebAuthn.verifyAuthenticationResponse.mockResolvedValueOnce({
        verified: true,
        authenticationInfo: { newCounter: 1 },
      });
      (User.findById as jest.Mock).mockReturnValueOnce({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({
            _id: { toString: () => "user123" },
            email: "test@example.com",
            isActive: false,
          }),
        }),
      });
      (UserProjectMembership.findOne as jest.Mock).mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue({
          _id: { toString: () => "membership123" },
          role: MembershipRole.Member,
        }),
      });

      await verifyAuthentication(
        mockReq as ApiKeyRequest,
        { status: responseStatus } as unknown as Response
      );

      expect(responseStatus).toHaveBeenCalledWith(401);
      expect(responseJson).toHaveBeenCalledWith({ message: "Account is disabled" });
      expect(RefreshToken.create).not.toHaveBeenCalled();
    });

    it("should reject a challengeId that is not an id before querying", async () => {
      const req: Partial<ApiKeyRequest> = {
        body: { challengeId: { $ne: null }, credential: { id: "Y3JlZC1pZA" } },
        projectId: "project-123",
      };

      await verifyAuthentication(
        req as ApiKeyRequest,
        { status: responseStatus } as unknown as Response
      );

      expect(responseStatus).toHaveBeenCalledWith(400);
      expect(WebAuthnChallenge.findOneAndDelete).not.toHaveBeenCalled();
    });

    it("should reject a credential id that is not a string before querying", async () => {
      const req: Partial<ApiKeyRequest> = {
        body: { challengeId: "64b7f0c2a1b2c3d4e5f60123", credential: { id: { $gt: "" } } },
        projectId: "project-123",
      };

      await verifyAuthentication(
        req as ApiKeyRequest,
        { status: responseStatus } as unknown as Response
      );

      expect(responseStatus).toHaveBeenCalledWith(400);
      expect(PasskeyCredential.findOne).not.toHaveBeenCalled();
    });

    it("should return 400 if challenge not found", async () => {
      (WebAuthnChallenge.findOneAndDelete as jest.Mock).mockResolvedValueOnce(null);

      await verifyAuthentication(
        mockReq as ApiKeyRequest,
        { status: responseStatus } as unknown as Response
      );

      expect(responseStatus).toHaveBeenCalledWith(400);
    });

    it("should return 401 if credential not recognized", async () => {
      (WebAuthnChallenge.findOneAndDelete as jest.Mock).mockResolvedValueOnce({
        challenge: "auth-challenge",
      });
      (PasskeyCredential.findOne as jest.Mock).mockResolvedValueOnce(null);

      await verifyAuthentication(
        mockReq as ApiKeyRequest,
        { status: responseStatus } as unknown as Response
      );

      expect(responseStatus).toHaveBeenCalledWith(401);
    });

    it("should return 401 if verification fails", async () => {
      (WebAuthnChallenge.findOneAndDelete as jest.Mock).mockResolvedValueOnce({
        challenge: "auth-challenge",
      });
      (PasskeyCredential.findOne as jest.Mock).mockResolvedValueOnce({
        credentialId: "Y3JlZC1pZA",
        publicKey: Buffer.from([1, 2, 3]),
        counter: 0,
        transports: ["internal"],
        userId: "user123",
      });
      simpleWebAuthn.verifyAuthenticationResponse.mockResolvedValueOnce({
        verified: false,
      });

      await verifyAuthentication(
        mockReq as ApiKeyRequest,
        { status: responseStatus } as unknown as Response
      );

      expect(responseStatus).toHaveBeenCalledWith(401);
    });

    it("should return 403 if no active membership", async () => {
      (WebAuthnChallenge.findOneAndDelete as jest.Mock).mockResolvedValueOnce({
        challenge: "auth-challenge",
      });
      (PasskeyCredential.findOne as jest.Mock).mockResolvedValueOnce({
        credentialId: "Y3JlZC1pZA",
        publicKey: Buffer.from([1, 2, 3]),
        counter: 0,
        transports: ["internal"],
        userId: "user123",
        save: jest.fn(),
      });
      simpleWebAuthn.verifyAuthenticationResponse.mockResolvedValueOnce({
        verified: true,
        authenticationInfo: { newCounter: 1 },
      });
      (User.findById as jest.Mock).mockReturnValueOnce({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({
            _id: { toString: () => "user123" },
            email: "test@example.com",
          }),
        }),
      });
      (UserProjectMembership.findOne as jest.Mock).mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue(null),
      });

      await verifyAuthentication(
        mockReq as ApiKeyRequest,
        { status: responseStatus } as unknown as Response
      );

      expect(responseStatus).toHaveBeenCalledWith(403);
    });
  });

  describe("listCredentials", () => {
    it("should return 200 with credentials list", async () => {
      const mockReq: Partial<AuthRequest> = {
        user: {
          id: "user123",
          email: "test@example.com",
          role: MembershipRole.Member,
          projectId: "project-123",
          membershipId: "membership123",
        },
      };

      const createdAt = new Date();
      const mockCredentials = [
        {
          _id: "cred-id-123",
          name: "My Passkey",
          deviceType: "multiDevice",
          backedUp: true,
          createdAt,
        },
      ];
      (PasskeyCredential.find as jest.Mock).mockReturnValueOnce({
        select: jest.fn().mockReturnValue({
          sort: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue(mockCredentials),
          }),
        }),
      });

      await listCredentials(
        mockReq as AuthRequest,
        { status: responseStatus } as unknown as Response
      );

      expect(responseStatus).toHaveBeenCalledWith(200);
      expect(responseJson).toHaveBeenCalledWith({
        credentials: [
          {
            id: "cred-id-123",
            name: "My Passkey",
            deviceType: "multiDevice",
            backedUp: true,
            createdAt,
          },
        ],
      });
    });
  });

  describe("updateCredential", () => {
    it("should return 200 on successful update", async () => {
      const mockReq: Partial<AuthRequest> = {
        user: {
          id: "user123",
          email: "test@example.com",
          role: MembershipRole.Member,
          projectId: "project-123",
          membershipId: "membership123",
        },
        params: { id: "cred-id-123" },
        body: { name: "Updated Name" },
      };

      const createdAt = new Date();
      const mockUpdated = {
        _id: "cred-id-123",
        name: "Updated Name",
        deviceType: "multiDevice",
        backedUp: false,
        createdAt,
      };
      (PasskeyCredential.findOneAndUpdate as jest.Mock).mockReturnValueOnce({
        select: jest.fn().mockResolvedValueOnce(mockUpdated),
      });

      await updateCredential(
        mockReq as unknown as AuthRequest,
        { status: responseStatus } as unknown as Response
      );

      expect(responseStatus).toHaveBeenCalledWith(200);
      expect(responseJson).toHaveBeenCalledWith({
        credential: {
          id: "cred-id-123",
          name: "Updated Name",
          deviceType: "multiDevice",
          backedUp: false,
          createdAt,
        },
      });
    });

    it("should return 400 if name is missing", async () => {
      const mockReq: Partial<AuthRequest> = {
        user: {
          id: "user123",
          email: "test@example.com",
          role: MembershipRole.Member,
          projectId: "project-123",
          membershipId: "membership123",
        },
        body: {},
      };

      await updateCredential(
        mockReq as AuthRequest,
        { status: responseStatus } as unknown as Response
      );

      expect(responseStatus).toHaveBeenCalledWith(400);
    });

    it("should return 404 if credential not found", async () => {
      const mockReq: Partial<AuthRequest> = {
        user: {
          id: "user123",
          email: "test@example.com",
          role: MembershipRole.Member,
          projectId: "project-123",
          membershipId: "membership123",
        },
        params: { id: "nonexistent" },
        body: { name: "Updated Name" },
      };

      (PasskeyCredential.findOneAndUpdate as jest.Mock).mockReturnValueOnce({
        select: jest.fn().mockResolvedValueOnce(null),
      });

      await updateCredential(
        mockReq as unknown as AuthRequest,
        { status: responseStatus } as unknown as Response
      );

      expect(responseStatus).toHaveBeenCalledWith(404);
    });
  });

  describe("deleteCredential", () => {
    it("should return 204 on successful delete", async () => {
      const mockReq: Partial<AuthRequest> = {
        user: {
          id: "user123",
          email: "test@example.com",
          role: MembershipRole.Member,
          projectId: "project-123",
          membershipId: "membership123",
        },
        params: { id: "cred-id-123" },
      };

      (PasskeyCredential.findOneAndDelete as jest.Mock).mockResolvedValueOnce({
        _id: "cred-id-123",
      });

      await deleteCredential(
        mockReq as unknown as AuthRequest,
        { status: responseStatus } as unknown as Response
      );

      expect(responseStatus).toHaveBeenCalledWith(204);
    });

    it("should return 404 if credential not found", async () => {
      const mockReq: Partial<AuthRequest> = {
        user: {
          id: "user123",
          email: "test@example.com",
          role: MembershipRole.Member,
          projectId: "project-123",
          membershipId: "membership123",
        },
        params: { id: "nonexistent" },
      };

      (PasskeyCredential.findOneAndDelete as jest.Mock).mockResolvedValueOnce(null);

      await deleteCredential(
        mockReq as unknown as AuthRequest,
        { status: responseStatus } as unknown as Response
      );

      expect(responseStatus).toHaveBeenCalledWith(404);
    });
  });

  describe("optOutPasskey", () => {
    it("should return 200 on successful opt-out", async () => {
      const mockReq: Partial<AuthRequest> = {
        user: {
          id: "user123",
          email: "test@example.com",
          role: MembershipRole.Member,
          projectId: "project-123",
          membershipId: "membership123",
        },
      };

      (UserProjectMembership.findOneAndUpdate as jest.Mock).mockResolvedValueOnce({
        metadata: { preferences: { passkeyOptedOut: true } },
      });

      await optOutPasskey(
        mockReq as AuthRequest,
        { status: responseStatus } as unknown as Response
      );

      expect(responseStatus).toHaveBeenCalledWith(200);
      expect(responseJson).toHaveBeenCalledWith({
        message: "Opted out of passkey enrollment",
      });
    });

    it("should return 404 if membership not found", async () => {
      const mockReq: Partial<AuthRequest> = {
        user: {
          id: "user123",
          email: "test@example.com",
          role: MembershipRole.Member,
          projectId: "project-123",
          membershipId: "membership123",
        },
      };

      (UserProjectMembership.findOneAndUpdate as jest.Mock).mockResolvedValueOnce(null);

      await optOutPasskey(
        mockReq as AuthRequest,
        { status: responseStatus } as unknown as Response
      );

      expect(responseStatus).toHaveBeenCalledWith(404);
    });
  });
});
