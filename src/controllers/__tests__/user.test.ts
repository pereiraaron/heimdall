import { Response } from "express";
import { MembershipRole, MembershipStatus, AuthRequest } from "../../types";
import { getAllUsers, getUserById, updateUserById, deleteUserById } from "../user";
import { User, UserProjectMembership } from "../../models";

jest.mock("mongoose", () => {
  const originalModule = jest.requireActual("mongoose");
  return {
    __esModule: true,
    ...originalModule,
    connect: jest.fn().mockResolvedValue(true),
  };
});

jest.mock("../../services/cleanupUserData", () => ({
  cleanupOrphanedUser: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("../../models", () => ({
  User: {
    findByIdAndUpdate: jest.fn(),
    findByIdAndDelete: jest.fn(),
  },
  UserProjectMembership: {
    find: jest.fn().mockReturnThis(),
    findOne: jest.fn().mockReturnThis(),
    findOneAndDelete: jest.fn(),
    deleteOne: jest.fn(),
    countDocuments: jest.fn(),
    populate: jest.fn(),
    exists: jest.fn(),
  },
}));

/** Mirrors the .select().populate().sort().skip().limit().lean() query chain. */
const buildFindChain = (lean: jest.Mock) => {
  const chain: Record<string, jest.Mock> = {};
  for (const method of ["select", "populate", "sort", "skip", "limit"]) {
    chain[method] = jest.fn(() => chain);
  }
  chain.lean = lean;
  return chain;
};

const mockFindChain = (value: unknown) => buildFindChain(jest.fn().mockResolvedValue(value));

const mockFindChainRejecting = (error: Error) => buildFindChain(jest.fn().mockRejectedValue(error));

describe("User Controller", () => {
  let mockRequest: Partial<AuthRequest>;
  let mockResponse: Partial<Response>;
  let responseJson: jest.Mock;
  let responseStatus: jest.Mock;

  beforeEach(() => {
    responseJson = jest.fn().mockReturnThis();
    responseStatus = jest.fn().mockReturnValue({ json: responseJson });

    mockRequest = {
      params: {
        id: "mock-user-id",
      },
      body: {
        email: "test@example.com",
        username: "testuser",
      },
      user: {
        id: "current-user-id",
        email: "current@example.com",
        role: MembershipRole.Admin,
        projectId: "project-123",
        membershipId: "membership-123",
      },
    };

    mockResponse = {
      status: responseStatus,
      json: responseJson,
    };

    jest.clearAllMocks();
  });

  describe("getAllUsers", () => {
    it("should return users scoped to project with status 200", async () => {
      const mockMemberships = [
        {
          _id: "membership-1",
          userId: {
            _id: "1",
            email: "user1@example.com",
            username: "user1",
            toObject: () => ({ _id: "1", email: "user1@example.com", username: "user1" }),
          },
          role: MembershipRole.Member,
          joinedAt: new Date(),
        },
        {
          _id: "membership-2",
          userId: {
            _id: "2",
            email: "user2@example.com",
            username: "user2",
            toObject: () => ({ _id: "2", email: "user2@example.com", username: "user2" }),
          },
          role: MembershipRole.Admin,
          joinedAt: new Date(),
        },
      ];

      (UserProjectMembership.find as jest.Mock).mockReturnValue(mockFindChain(mockMemberships));
      (UserProjectMembership.countDocuments as jest.Mock).mockResolvedValue(2);

      await getAllUsers(mockRequest as AuthRequest, mockResponse as Response);

      expect(UserProjectMembership.find).toHaveBeenCalledWith({
        projectId: "project-123",
        status: MembershipStatus.Active,
      });
      expect(responseStatus).toHaveBeenCalledWith(200);
      expect(responseJson).toHaveBeenCalledWith(
        expect.objectContaining({ page: 1, limit: 50, total: 2 })
      );
    });

    it("should apply page and limit from the query string", async () => {
      const chain = mockFindChain([]);
      (UserProjectMembership.find as jest.Mock).mockReturnValue(chain);
      (UserProjectMembership.countDocuments as jest.Mock).mockResolvedValue(0);
      mockRequest.query = { page: "3", limit: "10" };

      await getAllUsers(mockRequest as AuthRequest, mockResponse as Response);

      expect(chain.skip).toHaveBeenCalledWith(20);
      expect(chain.limit).toHaveBeenCalledWith(10);
    });

    it("should continue after a cursor without using skip", async () => {
      const chain = mockFindChain([]);
      (UserProjectMembership.find as jest.Mock).mockReturnValue(chain);
      (UserProjectMembership.countDocuments as jest.Mock).mockResolvedValue(0);
      mockRequest.query = { after: "507f1f77bcf86cd799439011", page: "5" };

      await getAllUsers(mockRequest as AuthRequest, mockResponse as Response);

      expect(UserProjectMembership.find).toHaveBeenCalledWith(
        expect.objectContaining({ _id: { $gt: "507f1f77bcf86cd799439011" } })
      );
      expect(chain.skip).toHaveBeenCalledWith(0);
    });

    it("should skip the count query when count=false", async () => {
      (UserProjectMembership.find as jest.Mock).mockReturnValue(mockFindChain([]));
      mockRequest.query = { count: "false" };

      await getAllUsers(mockRequest as AuthRequest, mockResponse as Response);

      expect(UserProjectMembership.countDocuments).not.toHaveBeenCalled();
      expect(responseStatus).toHaveBeenCalledWith(200);
    });

    it("should return a nextCursor when the page is full", async () => {
      (UserProjectMembership.find as jest.Mock).mockReturnValue(
        mockFindChain([
          { _id: "a", userId: {} },
          { _id: "b", userId: {} },
        ])
      );
      (UserProjectMembership.countDocuments as jest.Mock).mockResolvedValue(5);
      mockRequest.query = { limit: "2" };

      await getAllUsers(mockRequest as AuthRequest, mockResponse as Response);

      expect(responseJson).toHaveBeenCalledWith(expect.objectContaining({ nextCursor: "b" }));
    });

    it("should clamp an oversized limit to the maximum page size", async () => {
      const chain = mockFindChain([]);
      (UserProjectMembership.find as jest.Mock).mockReturnValue(chain);
      (UserProjectMembership.countDocuments as jest.Mock).mockResolvedValue(0);
      mockRequest.query = { limit: "100000" };

      await getAllUsers(mockRequest as AuthRequest, mockResponse as Response);

      expect(chain.limit).toHaveBeenCalledWith(200);
    });

    it("should handle errors and return status 500", async () => {
      const error = new Error("Database error");
      (UserProjectMembership.countDocuments as jest.Mock).mockResolvedValue(0);
      (UserProjectMembership.find as jest.Mock).mockReturnValue(mockFindChainRejecting(error));

      await getAllUsers(mockRequest as AuthRequest, mockResponse as Response);

      expect(responseStatus).toHaveBeenCalledWith(500);
      expect(responseJson).toHaveBeenCalledWith({
        message: "Error fetching users",
      });
    });
  });

  describe("getUserById", () => {
    it("should return a user with status 200 when user exists in project", async () => {
      const mockMembership = {
        _id: "membership-id",
        userId: {
          _id: "mock-user-id",
          email: "user@example.com",
          username: "testuser",
          toObject: () => ({
            _id: "mock-user-id",
            email: "user@example.com",
            username: "testuser",
          }),
        },
        role: MembershipRole.Member,
        joinedAt: new Date(),
        metadata: {},
      };

      (UserProjectMembership.findOne as jest.Mock).mockReturnValue({
        populate: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(mockMembership),
        }),
      });

      await getUserById(mockRequest as AuthRequest, mockResponse as Response);

      expect(UserProjectMembership.findOne).toHaveBeenCalledWith({
        userId: "mock-user-id",
        projectId: "project-123",
        status: MembershipStatus.Active,
      });
      expect(responseStatus).toHaveBeenCalledWith(200);
    });

    it("should return 404 when user does not exist in project", async () => {
      (UserProjectMembership.findOne as jest.Mock).mockReturnValue({
        populate: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(null),
        }),
      });

      await getUserById(mockRequest as AuthRequest, mockResponse as Response);

      expect(responseStatus).toHaveBeenCalledWith(404);
      expect(responseJson).toHaveBeenCalledWith({ message: "User not found in this project" });
    });

    it("should handle errors and return status 500", async () => {
      const error = new Error("Database error");
      (UserProjectMembership.findOne as jest.Mock).mockReturnValue({
        populate: jest.fn().mockReturnValue({
          lean: jest.fn().mockRejectedValue(error),
        }),
      });

      await getUserById(mockRequest as AuthRequest, mockResponse as Response);

      expect(responseStatus).toHaveBeenCalledWith(500);
      expect(responseJson).toHaveBeenCalledWith({
        message: "Error fetching user",
      });
    });
  });

  describe("updateUserById", () => {
    const mockMembershipQuery = (lean: jest.Mock) =>
      (UserProjectMembership.findOne as jest.Mock).mockReturnValue({
        select: jest.fn().mockReturnValue({ lean }),
      });

    beforeEach(() => {
      mockRequest.body = { username: "testuser" };
    });

    it("should update a user and return status 200", async () => {
      const mockUpdatedUser = {
        _id: "mock-user-id",
        email: "test@example.com",
        username: "testuser",
      };
      mockMembershipQuery(jest.fn().mockResolvedValue({ role: MembershipRole.Member }));
      (User.findByIdAndUpdate as jest.Mock).mockReturnValue({
        lean: jest.fn().mockResolvedValue(mockUpdatedUser),
      });

      await updateUserById(mockRequest as AuthRequest, mockResponse as Response);

      expect(User.findByIdAndUpdate).toHaveBeenCalledWith(
        "mock-user-id",
        { username: "testuser" },
        expect.anything()
      );
      expect(responseStatus).toHaveBeenCalledWith(200);
      expect(responseJson).toHaveBeenCalledWith({
        message: "User updated",
        user: { ...mockUpdatedUser, role: MembershipRole.Member },
      });
    });

    it("should refuse to change the email, since users are shared across projects", async () => {
      mockRequest.body = { email: "attacker@example.com", username: "testuser" };

      await updateUserById(mockRequest as AuthRequest, mockResponse as Response);

      expect(responseStatus).toHaveBeenCalledWith(400);
      expect(User.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it("should return 404 when user does not exist in project", async () => {
      mockMembershipQuery(jest.fn().mockResolvedValue(null));

      await updateUserById(mockRequest as AuthRequest, mockResponse as Response);

      expect(responseStatus).toHaveBeenCalledWith(404);
      expect(responseJson).toHaveBeenCalledWith({ message: "User not found in this project" });
    });

    it("should handle errors and return status 500", async () => {
      mockMembershipQuery(jest.fn().mockRejectedValue(new Error("Database error")));

      await updateUserById(mockRequest as AuthRequest, mockResponse as Response);

      expect(responseStatus).toHaveBeenCalledWith(500);
      expect(responseJson).toHaveBeenCalledWith({
        message: "Error updating user",
      });
    });
  });

  describe("deleteUserById", () => {
    const mockTarget = (value: unknown) =>
      (UserProjectMembership.findOne as jest.Mock).mockReturnValue({
        select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(value) }),
      });

    it("should delete a user from project and return status 200", async () => {
      mockTarget({ _id: "membership-id", role: MembershipRole.Member });
      (UserProjectMembership.deleteOne as jest.Mock).mockResolvedValue({ deletedCount: 1 });

      await deleteUserById(mockRequest as AuthRequest, mockResponse as Response);

      expect(UserProjectMembership.findOne).toHaveBeenCalledWith({
        userId: "mock-user-id",
        projectId: "project-123",
      });
      expect(UserProjectMembership.deleteOne).toHaveBeenCalledWith({ _id: "membership-id" });
      expect(responseStatus).toHaveBeenCalledWith(200);
      expect(responseJson).toHaveBeenCalledWith({
        message: "User removed from project successfully",
      });
    });

    it("should refuse to remove the owner", async () => {
      mockTarget({ _id: "membership-id", role: MembershipRole.Owner });

      await deleteUserById(mockRequest as AuthRequest, mockResponse as Response);

      expect(responseStatus).toHaveBeenCalledWith(403);
      expect(UserProjectMembership.deleteOne).not.toHaveBeenCalled();
    });

    it("should refuse to remove a member with an equal role", async () => {
      mockTarget({ _id: "membership-id", role: MembershipRole.Admin });

      await deleteUserById(mockRequest as AuthRequest, mockResponse as Response);

      expect(responseStatus).toHaveBeenCalledWith(403);
      expect(UserProjectMembership.deleteOne).not.toHaveBeenCalled();
    });

    it("should return 404 when user does not exist in project", async () => {
      mockTarget(null);

      await deleteUserById(mockRequest as AuthRequest, mockResponse as Response);

      expect(responseStatus).toHaveBeenCalledWith(404);
      expect(responseJson).toHaveBeenCalledWith({ message: "User not found in this project" });
    });

    it("should handle errors and return status 500", async () => {
      (UserProjectMembership.findOne as jest.Mock).mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockRejectedValue(new Error("Database error")),
        }),
      });

      await deleteUserById(mockRequest as AuthRequest, mockResponse as Response);

      expect(responseStatus).toHaveBeenCalledWith(500);
      expect(responseJson).toHaveBeenCalledWith({
        message: "Error removing user",
      });
    });
  });
});
